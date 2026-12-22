/**
 * Shared attempt-idempotency rail for `/api/v1` (ADR-0020).
 *
 * Routes opt in with `config: { idempotency: "keyed" | "natural" }`. A keyed
 * route requires `Idempotency-Key`; a natural route only uses the rail when a
 * key is supplied. Routes without the config stay untouched during migration.
 */
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { createHash } from "node:crypto";

import { attemptCallerIdentity } from "../auth/authorization.ts";
import { badRequest, conflict } from "../errors/appError.ts";
import AttemptIdempotency from "../models/attemptIdempotency.ts";

export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";
export const IDEMPOTENCY_KEY_MAX_LENGTH = 255;
export const ATTEMPT_TTL_MS = 24 * 60 * 60 * 1000;
const PENDING_TTL_MS = 5 * 60 * 1000;

export type IdempotencyMode = "keyed" | "natural";

declare module "fastify" {
  interface FastifyContextConfig {
    idempotency?: IdempotencyMode;
  }
}

interface AttemptContext {
  attemptId: string;
  key: string;
}

interface StoredAttempt {
  fingerprint: string;
  state: "pending" | "completed";
  responseStatus?: number;
  responseBody?: string;
  responseContentType?: string;
  expiresAt: Date;
}

const requestAttempts = new WeakMap<FastifyRequest, AttemptContext>();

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

/** Method + path + canonical body, plus query when the request carried one. */
export function requestFingerprint(req: FastifyRequest): string {
  const path = req.url.split("?")[0] ?? req.url;
  const query = canonicalize(req.query ?? {});
  const hasQuery =
    query !== null &&
    typeof query === "object" &&
    Object.keys(query as Record<string, unknown>).length > 0;
  const payload = {
    method: req.method.toUpperCase(),
    path,
    ...(hasQuery ? { query } : {}),
    body: canonicalize(req.body ?? null),
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

type BeginOutcome =
  | { kind: "execute"; attemptId: string }
  | {
      kind: "replay";
      statusCode: number;
      body: string;
      contentType: string;
    }
  | { kind: "conflict"; detail: string };

async function beginAttempt(params: {
  caller: string;
  method: string;
  route: string;
  key: string;
  fingerprint: string;
}): Promise<BeginOutcome> {
  const now = new Date();

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const created = await AttemptIdempotency.create({
        caller: params.caller,
        method: params.method,
        route: params.route,
        key: params.key,
        fingerprint: params.fingerprint,
        state: "pending",
        expiresAt: new Date(now.getTime() + PENDING_TTL_MS),
      });
      return { kind: "execute", attemptId: String(created._id) };
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;

      const existing = (await AttemptIdempotency.findOne({
        caller: params.caller,
        method: params.method,
        route: params.route,
        key: params.key,
      }).lean()) as StoredAttempt | null;

      if (!existing) continue;

      if (existing.expiresAt.getTime() <= now.getTime()) {
        await AttemptIdempotency.deleteOne({
          _id: (existing as unknown as { _id: string })._id,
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
        return {
          kind: "conflict",
          detail: "A request with this Idempotency-Key is already in progress",
        };
      }

      return {
        kind: "replay",
        statusCode: existing.responseStatus ?? 200,
        body: existing.responseBody ?? "",
        contentType: existing.responseContentType ?? "application/json",
      };
    }
  }

  throw conflict("Could not reserve this Idempotency-Key; please retry");
}

async function completeAttempt(
  attemptId: string,
  statusCode: number,
  body: string,
  contentType: string,
): Promise<void> {
  await AttemptIdempotency.updateOne(
    { _id: attemptId, state: "pending" },
    {
      $set: {
        state: "completed",
        responseStatus: statusCode,
        responseBody: body,
        responseContentType: contentType,
        expiresAt: new Date(Date.now() + ATTEMPT_TTL_MS),
      },
    },
  );
}

async function releaseAttempt(attemptId: string): Promise<void> {
  await AttemptIdempotency.deleteOne({ _id: attemptId, state: "pending" });
}

function headerText(value: unknown): string {
  if (Array.isArray(value)) return String(value[0] ?? "");
  return typeof value === "string" ? value : String(value ?? "");
}

function serializePayload(payload: unknown): string {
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

function sendReplay(
  reply: FastifyReply,
  outcome: Extract<BeginOutcome, { kind: "replay" }>,
): FastifyReply {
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
        throw badRequest("Idempotency-Key header is required", [
          {
            path: IDEMPOTENCY_KEY_HEADER,
            message: "A non-empty idempotency key is required",
          },
        ]);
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

    const outcome = await beginAttempt({
      caller: attemptCallerIdentity(req),
      method: req.method.toUpperCase(),
      route: req.routeOptions.url ?? req.url.split("?")[0] ?? req.url,
      key,
      fingerprint: requestFingerprint(req),
    });

    if (outcome.kind === "replay") {
      return sendReplay(reply, outcome);
    }
    if (outcome.kind === "conflict") {
      throw conflict(outcome.detail);
    }

    requestAttempts.set(req, { attemptId: outcome.attemptId, key });
  });

  app.addHook("onSend", async (req, reply, payload) => {
    const context = requestAttempts.get(req);
    if (!context) return payload;
    requestAttempts.delete(req);

    const statusCode = reply.statusCode;
    if (statusCode >= 500) {
      await releaseAttempt(context.attemptId);
      return payload;
    }

    await completeAttempt(
      context.attemptId,
      statusCode,
      serializePayload(payload),
      headerText(reply.getHeader("content-type")) || "application/json",
    );
    return payload;
  });
}
