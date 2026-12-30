/**
 * Shared attempt-idempotency rail for `/api/v1` (ADR-0020).
 *
 * Every mutating route is classified in ADR-0020 §9. Keyed routes opt in with
 * `config: { idempotency: "keyed" }` and require `Idempotency-Key`; natural
 * routes opt in with `config: { idempotency: "natural" }` and use the rail
 * only when a key is supplied. Auth/session and read routes leave the config
 * unset.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHash, randomUUID } from "node:crypto";
import type { ClientSession } from "mongoose";

import { isOpenAttemptFailure } from "restaurant-pos-packages/utils/idempotency";
import { signedInAttemptCaller } from "../auth/authorization.ts";
import {
  badRequest,
  conflict,
  conflictAs,
  internal,
  isAccessRefusal,
  type ProblemSlug,
} from "../errors/appError.ts";
import AttemptIdempotency from "../models/attemptIdempotency.ts";
import { isDuplicateKeyError } from "../mongo/duplicateKey.ts";
import { readRawMultipart } from "../schemas/multipart.ts";

export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";
export const IDEMPOTENCY_KEY_MAX_LENGTH = 255;
export const ATTEMPT_TTL_MS = 24 * 60 * 60 * 1000;
export const ATTEMPT_LEASE_MS = 30 * 1000;
const LEASE_RENEW_INTERVAL_MS = ATTEMPT_LEASE_MS / 3;

/** Shared route config for the two ADR-0020 attempt classes. */
export const KEYED_ATTEMPT = { idempotency: "keyed" } as const;
export const NATURAL_ATTEMPT = { idempotency: "natural" } as const;

export type IdempotencyMode = "keyed" | "natural";
export type AttemptCaller =
  | `user:${string}`
  | `email:${string}`
  | "public";

declare module "fastify" {
  interface FastifyContextConfig {
    idempotency?: IdempotencyMode;
  }
}

interface AttemptLease {
  attemptId: string;
  leaseId: string;
}

interface AttemptContext {
  key: string;
  lease: AttemptLease;
  outcomeRecorded: boolean;
  accessRefused: boolean;
  stopLeaseRenewal: () => void;
}

type BeginOutcome =
  | { kind: "execute"; lease: AttemptLease }
  | {
      kind: "replay";
      statusCode: number;
      body: string;
      contentType: string;
      setCookies: string[];
    }
  | { kind: "conflict"; detail: string; slug?: ProblemSlug };

const requestAttempts = new WeakMap<FastifyRequest, AttemptContext>();

function requestPath(req: FastifyRequest): string {
  return req.url.split("?")[0] ?? req.url;
}

/** Route pattern the rail scopes attempts to (ADR-0020 §4). */
export function requestAttemptRoute(req: FastifyRequest): string {
  return req.routeOptions.url ?? requestPath(req);
}

/** Concrete request path (without query) the rail fingerprints. */
export function requestAttemptPath(req: FastifyRequest): string {
  return requestPath(req);
}

function readHeader(req: FastifyRequest, name: string): string | undefined {
  const raw = req.headers[name.toLowerCase()];
  if (Array.isArray(raw)) return raw[0];
  return raw;
}

function readIdempotencyKey(req: FastifyRequest): string | undefined {
  return (
    readHeader(req, IDEMPOTENCY_KEY_HEADER) ??
    readHeader(req, "X-Idempotency-Key")
  );
}

function acceptedKey(req: FastifyRequest): string | undefined {
  return requestAttempts.get(req)?.key;
}

/**
 * The trimmed key the rail accepted for this request. Route handlers on keyed
 * or key-bearing natural routes call this after the rail preHandler ran.
 */
export function acceptedAttemptKey(req: FastifyRequest): string {
  const key = acceptedKey(req);
  if (!key) throw new Error("No accepted Idempotency-Key for this request");
  return key;
}

function missingIdempotencyKey(): ReturnType<typeof badRequest> {
  return badRequest("Idempotency-Key header is required", [
    {
      path: IDEMPOTENCY_KEY_HEADER,
      message: "A non-empty idempotency key is required",
    },
  ]);
}

/**
 * Require the rail to have accepted a key for a request whose route is
 * natural overall but whose specific act is keyed (for example, terminating a
 * membership on the natural employee-update route).
 */
export function requireAcceptedAttemptKey(req: FastifyRequest): string {
  const key = acceptedKey(req);
  if (!key) throw missingIdempotencyKey();
  return key;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (
    value !== null &&
    typeof value === "object" &&
    !(value instanceof Date) &&
    !Buffer.isBuffer(value)
  ) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

/**
 * Canonical part order: multipart field order is equivalent for the same
 * payload, while repeated fields keep their relative order.
 */
function canonicalPartOrder<T extends { fieldname: string }>(parts: T[]): T[] {
  return parts
    .map((part, index) => ({ part, index }))
    .sort((left, right) => {
      if (left.part.fieldname < right.part.fieldname) return -1;
      if (left.part.fieldname > right.part.fieldname) return 1;
      return left.index - right.index;
    })
    .map(({ part }) => part);
}

async function multipartBody(req: FastifyRequest): Promise<unknown> {
  const { entries, files } = await readRawMultipart(req);
  return {
    entries: canonicalPartOrder(entries),
    files: canonicalPartOrder(
      files.map((file) => ({
        fieldname: file.fieldname,
        filename: file.filename,
        mimetype: file.mimetype,
        size: file.buffer.length,
        digest: createHash("sha256").update(file.buffer).digest("hex"),
      })),
    ),
  };
}

/** Method + path + canonical body, plus query when the request carried one. */
export async function requestFingerprint(
  req: FastifyRequest,
): Promise<string> {
  const query = canonicalize(req.query ?? {});
  const hasQuery =
    query !== null &&
    typeof query === "object" &&
    Object.keys(query as Record<string, unknown>).length > 0;
  const isMultipart =
    typeof req.isMultipart === "function" && req.isMultipart();
  const body = isMultipart
    ? canonicalize(await multipartBody(req))
    : canonicalize(req.body ?? null);
  const payload = {
    method: req.method.toUpperCase(),
    path: requestPath(req),
    ...(hasQuery ? { query } : {}),
    body,
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function attemptCaller(req: FastifyRequest): AttemptCaller {
  const signedIn = signedInAttemptCaller(req);
  if (signedIn) return signedIn;

  const body = req.body;
  if (body !== null && typeof body === "object" && !Array.isArray(body)) {
    const email = (body as { email?: unknown }).email;
    if (typeof email === "string" && email.trim().length > 0) {
      return `email:${email.trim().toLowerCase()}`;
    }
  }
  return "public";
}

function ownedByLease(
  lease: AttemptLease,
  state: "pending" | "completed",
) {
  return { _id: lease.attemptId, state, leaseId: lease.leaseId };
}

/** Legacy pending rows without a lease stay live until retention expiry. */
function expiredLeaseFilter(now: Date) {
  return { leaseExpiresAt: { $lte: now } };
}

async function renewLease(lease: AttemptLease): Promise<boolean> {
  const result = await AttemptIdempotency.updateOne(
    ownedByLease(lease, "pending"),
    { $set: { leaseExpiresAt: new Date(Date.now() + ATTEMPT_LEASE_MS) } },
  );
  return result.matchedCount === 1;
}

function startLeaseRenewal(lease: AttemptLease): () => void {
  let renewing = false;
  const timer = setInterval(() => {
    if (renewing) return;
    renewing = true;
    void renewLease(lease)
      .then(
        (owned) => {
          if (!owned) clearInterval(timer);
        },
        () => {
          // Transient renewal failure keeps the current lease; the next tick retries.
        },
      )
      .finally(() => {
        renewing = false;
      });
  }, LEASE_RENEW_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

async function beginAttempt(params: {
  caller: AttemptCaller;
  method: string;
  route: string;
  key: string;
  fingerprint: string;
}): Promise<BeginOutcome> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const now = new Date();
    const leaseId = randomUUID();
    const leaseExpiresAt = new Date(now.getTime() + ATTEMPT_LEASE_MS);
    const expiresAt = new Date(now.getTime() + ATTEMPT_TTL_MS);
    try {
      const created = await AttemptIdempotency.create({
        caller: params.caller,
        method: params.method,
        route: params.route,
        key: params.key,
        fingerprint: params.fingerprint,
        state: "pending",
        leaseId,
        leaseExpiresAt,
        expiresAt,
      });
      return {
        kind: "execute",
        lease: { attemptId: String(created._id), leaseId },
      };
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;

      const existing = await AttemptIdempotency.findOne({
        caller: params.caller,
        method: params.method,
        route: params.route,
        key: params.key,
      }).lean();

      if (!existing) continue;

      if (existing.expiresAt.getTime() <= now.getTime()) {
        await AttemptIdempotency.deleteOne({
          _id: existing._id,
          expiresAt: { $lte: now },
        });
        continue;
      }

      if (existing.fingerprint !== params.fingerprint) {
        return {
          kind: "conflict",
          detail: "Idempotency-Key was already used with a different request",
        };
      }

      if (existing.state === "pending") {
        const reclaimed = await AttemptIdempotency.findOneAndUpdate(
          {
            _id: existing._id,
            state: "pending",
            ...expiredLeaseFilter(now),
          },
          { $set: { leaseId, leaseExpiresAt, expiresAt } },
          { returnDocument: "after" },
        ).lean();
        if (reclaimed) {
          return {
            kind: "execute",
            lease: { attemptId: String(reclaimed._id), leaseId },
          };
        }

        const current = await AttemptIdempotency.findOne({
          _id: existing._id,
        }).lean();
        if (!current || current.state === "completed") continue;
        return {
          kind: "conflict",
          detail: "A request with this Idempotency-Key is already in progress",
          slug: "idempotency-in-progress",
        };
      }

      return {
        kind: "replay",
        statusCode: existing.responseStatus ?? 200,
        body: existing.responseBody ?? "",
        contentType: existing.responseContentType ?? "application/json",
        setCookies: existing.responseSetCookies ?? [],
      };
    }
  }

  throw conflict("Could not reserve this Idempotency-Key; please retry");
}

async function completeAttempt(
  lease: AttemptLease,
  statusCode: number,
  body: string,
  contentType: string,
  setCookies: string[] = [],
  session?: ClientSession,
): Promise<boolean> {
  const update: Record<string, unknown> = {
    state: "completed",
    responseStatus: statusCode,
    responseBody: body,
    responseContentType: contentType,
    expiresAt: new Date(Date.now() + ATTEMPT_TTL_MS),
  };
  if (setCookies.length > 0) update.responseSetCookies = setCookies;
  const result = await AttemptIdempotency.updateOne(
    ownedByLease(lease, "pending"),
    { $set: update },
    session ? { session } : undefined,
  );
  return result.matchedCount === 1;
}

async function outcomeRecordedByLease(lease: AttemptLease): Promise<boolean> {
  const existing = await AttemptIdempotency.exists(
    ownedByLease(lease, "completed"),
  );
  return existing !== null;
}

/**
 * Record a completed outcome on the caller's transaction session so the
 * domain write and the stored replay outcome commit or roll back together
 * (ADR-0020). Natural routes without an accepted key have no attempt to
 * complete, so this is a no-op.
 */
export async function completeAttemptInTransaction(
  req: FastifyRequest,
  session: ClientSession,
  outcome: {
    statusCode: number;
    body: unknown;
    contentType?: string;
    setCookies?: string[];
  },
): Promise<void> {
  const context = requestAttempts.get(req);
  if (!context) return;

  const recorded = await completeAttempt(
    context.lease,
    outcome.statusCode,
    responseBodyText(outcome.body),
    outcome.contentType ?? "application/json",
    outcome.setCookies ?? [],
    session,
  );
  if (!recorded) {
    throw internal("Could not record the attempt outcome");
  }
}

/**
 * Record the outcome and commit the caller-owned transaction together. Use
 * this for the straight-line transaction handlers; retry-aware transaction
 * helpers call {@link completeAttemptInTransaction} inside their callback.
 */
export async function commitAttemptTransaction(
  req: FastifyRequest,
  session: ClientSession,
  outcome: { statusCode: number; body: unknown; contentType?: string },
): Promise<void> {
  await completeAttemptInTransaction(req, session, outcome);
  await session.commitTransaction();
}

function responseContentType(reply: FastifyReply): string {
  const value = reply.getHeader("content-type");
  if (Array.isArray(value)) return String(value[0] ?? "");
  return typeof value === "string" ? value : String(value ?? "");
}

function responseBodyText(payload: unknown): string {
  if (payload === null || payload === undefined) return "";
  if (Buffer.isBuffer(payload)) return payload.toString("utf8");
  if (typeof payload === "string") return payload;
  if (
    typeof payload === "object" &&
    payload !== null &&
    "pipe" in payload &&
    typeof (payload as { pipe?: unknown }).pipe === "function"
  ) {
    return "";
  }
  return JSON.stringify(payload);
}

function isValidationProblem(statusCode: number, body: string): boolean {
  if (statusCode !== 400 && statusCode !== 422) return false;
  try {
    const parsed = JSON.parse(body) as { type?: unknown };
    return (
      typeof parsed.type === "string" && parsed.type.endsWith("/validation")
    );
  } catch {
    return false;
  }
}

function responseSetCookies(reply: FastifyReply): string[] {
  const value = reply.getHeader("set-cookie");
  if (Array.isArray(value)) return value.map(String);
  return typeof value === "string" && value.length > 0 ? [value] : [];
}

function sendReplay(
  reply: FastifyReply,
  outcome: Extract<BeginOutcome, { kind: "replay" }>,
): FastifyReply {
  if (outcome.setCookies.length === 1) {
    reply.header("set-cookie", outcome.setCookies[0]);
  } else if (outcome.setCookies.length > 1) {
    reply.header("set-cookie", outcome.setCookies);
  }
  return reply
    .code(outcome.statusCode)
    .type(outcome.contentType)
    .send(outcome.body);
}

export function registerAttemptIdempotency(app: FastifyInstance): void {
  app.addHook("preHandler", async (req, reply) => {
    const mode = req.routeOptions.config?.idempotency;
    if (!mode) return;

    const key = readIdempotencyKey(req)?.trim();
    if (!key) {
      if (mode === "keyed") {
        throw missingIdempotencyKey();
      }
      return;
    }

    if (key.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
      throw badRequest("Idempotency-Key header is too long", [
        {
          path: IDEMPOTENCY_KEY_HEADER,
          message: `Idempotency key must be at most ${IDEMPOTENCY_KEY_MAX_LENGTH} characters`,
        },
      ]);
    }

    reply.header(IDEMPOTENCY_KEY_HEADER, key);

    const fingerprint = await requestFingerprint(req);
    const outcome = await beginAttempt({
      caller: attemptCaller(req),
      method: req.method.toUpperCase(),
      route: requestAttemptRoute(req),
      key,
      fingerprint,
    });

    if (outcome.kind === "replay") {
      return sendReplay(reply, outcome);
    }
    if (outcome.kind === "conflict") {
      throw outcome.slug
        ? conflictAs(outcome.detail, outcome.slug)
        : conflict(outcome.detail);
    }

    requestAttempts.set(req, {
      key,
      lease: outcome.lease,
      outcomeRecorded: false,
      accessRefused: false,
      stopLeaseRenewal: startLeaseRenewal(outcome.lease),
    });
  });

  // Access and authorization refusals are not completed attempt outcomes.
  // Mark them before the error handler serializes the reply so onSend can
  // release the pending row instead of storing a replayable refusal.
  app.addHook("onError", async (req, _reply, error) => {
    const context = requestAttempts.get(req);
    if (!context || context.outcomeRecorded) return;
    if (isAccessRefusal(error)) context.accessRefused = true;
  });

  // Record a successful handler outcome before response serialization and any
  // later hook can fail. A lost reply behind an internal 500 then replays this
  // success even for routes whose single domain write has no transaction;
  // transactional routes already store the same outcome with their commit.
  app.addHook("preSerialization", async (req, reply, payload) => {
    const context = requestAttempts.get(req);
    if (!context || context.outcomeRecorded || reply.statusCode >= 400) {
      return payload;
    }

    const recorded = await completeAttempt(
      context.lease,
      reply.statusCode,
      responseBodyText(payload),
      responseContentType(reply) || "application/json",
      responseSetCookies(reply),
    );
    if (!recorded && !(await outcomeRecordedByLease(context.lease))) {
      throw internal("Could not record the attempt outcome");
    }
    context.outcomeRecorded = true;
    return payload;
  });

  app.addHook("onSend", async (req, reply, payload) => {
    const context = requestAttempts.get(req);
    if (!context) return payload;
    context.stopLeaseRenewal();
    requestAttempts.delete(req);
    if (context.outcomeRecorded) {
      // Cookie serialization runs in an earlier onSend hook, after
      // preSerialization recorded the success outcome.
      const setCookies = responseSetCookies(reply);
      if (setCookies.length > 0) {
        await AttemptIdempotency.updateOne(
          ownedByLease(context.lease, "completed"),
          { $set: { responseSetCookies: setCookies } },
        );
      }
      return payload;
    }

    const body = responseBodyText(payload);
    // Validation and access refusals never executed the write, and an
    // ambiguous server failure may have committed before the reply failed.
    // Neither settles the key or replays a stale refusal.
    if (
      reply.statusCode === 401 ||
      (reply.statusCode === 403 && context.accessRefused) ||
      isValidationProblem(reply.statusCode, body) ||
      isOpenAttemptFailure(reply.statusCode)
    ) {
      await AttemptIdempotency.deleteOne(
        ownedByLease(context.lease, "pending"),
      );
      return payload;
    }

    await completeAttempt(
      context.lease,
      reply.statusCode,
      body,
      responseContentType(reply) || "application/json",
      responseSetCookies(reply),
    );
    return payload;
  });
}
