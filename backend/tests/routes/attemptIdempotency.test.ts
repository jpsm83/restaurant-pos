/**
 * Shared attempt-idempotency rail at the HTTP seam (ADR-0020).
 */
import Fastify, { type FastifyInstance } from "fastify";
import mongoose from "mongoose";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  AppError,
  conflict,
  domainForbidden,
  forbidden,
  internal,
  unauthorized,
} from "../../src/errors/appError.ts";
import { registerProblemDetailsHandler } from "../../src/errors/problemDetails.ts";
import {
  ATTEMPT_LEASE_MS,
  completeAttemptInTransaction,
  registerAttemptIdempotency,
} from "../../src/idempotency/attemptRail.ts";
import AttemptIdempotency from "../../src/models/attemptIdempotency.ts";
import { markAttemptInFlight } from "../helpers/idempotency.ts";

const TransactionalProbe =
  mongoose.models.TransactionalProbe ||
  mongoose.model(
    "TransactionalProbe",
    new mongoose.Schema({ label: { type: String, required: true } }),
  );

let keyedCalls = 0;
let cookieCalls = 0;
let keyedFailCalls = 0;
let keyedThrowCalls = 0;
let naturalCalls = 0;
let legacyCalls = 0;
let signupCalls = 0;
let selfOrderCalls = 0;
let versionedCalls = 0;
let validatedCalls = 0;
let handlerValidationCalls = 0;
let unauthorizedCalls = 0;
let accessRefusalCalls = 0;
let accessGranted = false;
let domainDeclineCalls = 0;
let transactionalCalls = 0;
let slowReleases: Array<() => void> = [];
let slowStarted: (() => void) | null = null;
let currentApp: FastifyInstance | null = null;

async function buildRailApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  registerProblemDetailsHandler(app);
  app.addHook("preValidation", async (req) => {
    const caller = req.headers["x-test-caller"];
    if (typeof caller === "string" && caller.length > 0) {
      req.authSession = {
        id: caller,
        email: `${caller}@test.com`,
        type: "user",
        role: "Customer",
      };
    }
  });
  registerAttemptIdempotency(app);

  app.addHook("preSerialization", async (req, _reply, payload) => {
    if (req.headers["x-test-fail-response"] === "1") {
      throw conflict("Response failed after commit");
    }
    if (req.headers["x-test-fail-response"] === "internal") {
      throw internal("Internal failure after commit");
    }
    return payload;
  });

  app.post(
    "/keyed",
    { config: { idempotency: "keyed" } },
    async (req, reply) => {
      keyedCalls += 1;
      return reply.code(201).send({ created: keyedCalls, body: req.body });
    },
  );

  app.post(
    "/keyed-cookie",
    { config: { idempotency: "keyed" } },
    async (_req, reply) => {
      cookieCalls += 1;
      reply.header("set-cookie", `session=value-${cookieCalls}; Path=/; HttpOnly`);
      return reply.code(201).send({ cookie: cookieCalls });
    },
  );

  app.post(
    "/keyed-validated",
    {
      config: { idempotency: "keyed" },
      schema: {
        body: {
          type: "object",
          required: ["amount"],
          additionalProperties: false,
          properties: { amount: { type: "number" } },
        },
      },
    },
    async (req) => {
      validatedCalls += 1;
      return { accepted: (req.body as { amount: number }).amount };
    },
  );

  app.post(
    "/keyed-fail",
    { config: { idempotency: "keyed" } },
    async () => {
      keyedFailCalls += 1;
      throw conflict("Attempt already settled");
    },
  );

  app.post(
    "/keyed-handler-validation",
    { config: { idempotency: "keyed" } },
    async (req) => {
      handlerValidationCalls += 1;
      if ((req.body as { amount?: number }).amount !== 1) {
        throw new AppError("Invalid amount", {
          statusCode: 400,
          slug: "validation",
        });
      }
      return { accepted: true };
    },
  );

  app.post(
    "/keyed-unauthorized",
    { config: { idempotency: "keyed" } },
    async () => {
      unauthorizedCalls += 1;
      throw unauthorized("Unauthorized");
    },
  );

  app.post(
    "/keyed-access-refusal",
    { config: { idempotency: "keyed" } },
    async () => {
      accessRefusalCalls += 1;
      if (!accessGranted) throw forbidden("Forbidden");
      return { allowed: true };
    },
  );

  app.post(
    "/keyed-domain-decline",
    { config: { idempotency: "keyed" } },
    async () => {
      domainDeclineCalls += 1;
      throw domainForbidden("Payment declined");
    },
  );

  app.post(
    "/keyed-throw",
    { config: { idempotency: "keyed" } },
    async (_req, reply) => {
      keyedThrowCalls += 1;
      if (keyedThrowCalls === 1) throw new Error("boom");
      return reply.code(201).send({ recovered: true });
    },
  );

  app.post(
    "/keyed-slow",
    { config: { idempotency: "keyed" } },
    async () => {
      keyedCalls += 1;
      slowStarted?.();
      await new Promise<void>((resolve) => {
        slowReleases.push(resolve);
      });
      return { slow: true };
    },
  );

  app.post(
    "/keyed-versioned",
    { config: { idempotency: "keyed" } },
    async (req, reply) => {
      versionedCalls += 1;
      if (req.headers["x-version"] !== "current") {
        throw conflict("Stale version");
      }
      return reply.code(201).send({ versioned: true });
    },
  );

  app.post(
    "/keyed-transactional",
    { config: { idempotency: "keyed" } },
    async (req, reply) => {
      transactionalCalls += 1;
      const session = await mongoose.startSession();
      session.startTransaction();
      try {
        await TransactionalProbe.create(
          [{ label: `probe-${transactionalCalls}` }],
          { session },
        );
        const responseBody = { probe: transactionalCalls };
        await completeAttemptInTransaction(req, session, {
          statusCode: 201,
          body: responseBody,
        });
        if ((req.body as { abort?: boolean }).abort) {
          throw conflict("Probe transaction aborted");
        }
        await session.commitTransaction();
        return reply.code(201).send(responseBody);
      } catch (error) {
        await session.abortTransaction().catch(() => undefined);
        throw error;
      } finally {
        session.endSession();
      }
    },
  );

  app.post(
    "/natural",
    { config: { idempotency: "natural" } },
    async () => {
      naturalCalls += 1;
      return { calls: naturalCalls };
    },
  );

  app.post("/legacy", async () => {
    legacyCalls += 1;
    return { calls: legacyCalls };
  });

  app.post(
    "/public-signup",
    { config: { idempotency: "keyed" } },
    async (req) => {
      signupCalls += 1;
      return { signedUp: req.body };
    },
  );

  app.post(
    "/self-order",
    { config: { idempotency: "keyed" } },
    async (req) => {
      selfOrderCalls += 1;
      return { orderId: `order-${selfOrderCalls}`, body: req.body };
    },
  );

  await app.ready();
  return app;
}

function resetCounters(): void {
  keyedCalls = 0;
  cookieCalls = 0;
  keyedFailCalls = 0;
  keyedThrowCalls = 0;
  naturalCalls = 0;
  legacyCalls = 0;
  signupCalls = 0;
  selfOrderCalls = 0;
  versionedCalls = 0;
  validatedCalls = 0;
  handlerValidationCalls = 0;
  unauthorizedCalls = 0;
  accessRefusalCalls = 0;
  accessGranted = false;
  domainDeclineCalls = 0;
  transactionalCalls = 0;
  slowReleases = [];
  slowStarted = null;
}

function releaseSlowRequests(): void {
  const releases = slowReleases;
  slowReleases = [];
  for (const release of releases) release();
}

async function app(): Promise<FastifyInstance> {
  if (!currentApp) currentApp = await buildRailApp();
  return currentApp;
}

describe("attempt idempotency rail", () => {
  beforeEach(() => {
    resetCounters();
  });

  it("rejects missing, blank, and overlong keys with problem details and stores nothing", async () => {
    const server = await app();

    for (const key of [undefined, "   ", "x".repeat(256)]) {
      const response = await server.inject({
        method: "POST",
        url: "/keyed",
        headers: {
          "x-test-caller": "user-1",
          ...(key === undefined ? {} : { "Idempotency-Key": key }),
        },
        payload: { amount: 10 },
      });

      expect(response.statusCode).toBe(400);
      expect(response.headers["content-type"]).toContain(
        "application/problem+json",
      );
      expect(response.json()).toMatchObject({
        status: 400,
        title: "Bad Request",
      });
    }

    expect(keyedCalls).toBe(0);

    const maxKey = await server.inject({
      method: "POST",
      url: "/keyed",
      headers: {
        "x-test-caller": "user-1",
        "Idempotency-Key": "x".repeat(255),
      },
      payload: { amount: 10 },
    });
    expect(maxKey.statusCode).toBe(201);
    expect(keyedCalls).toBe(1);
  });

  it("replays the original create status and body and echoes the accepted key", async () => {
    const server = await app();

    const first = await server.inject({
      method: "POST",
      url: "/keyed",
      headers: {
        "x-test-caller": "user-1",
        "X-Idempotency-Key": "attempt-1",
      },
      payload: { amount: 10 },
    });
    expect(first.statusCode).toBe(201);
    expect(first.headers["idempotency-key"]).toBe("attempt-1");

    const retry = await server.inject({
      method: "POST",
      url: "/keyed",
      headers: {
        "x-test-caller": "user-1",
        "Idempotency-Key": "attempt-1",
      },
      payload: { amount: 10 },
    });
    expect(retry.statusCode).toBe(201);
    expect(retry.headers["idempotency-key"]).toBe("attempt-1");
    expect(retry.json()).toEqual(first.json());
    expect(keyedCalls).toBe(1);
  });

  it("replays the original Set-Cookie header on a same-key retry", async () => {
    const server = await app();
    const headers = {
      "x-test-caller": "user-cookie",
      "Idempotency-Key": "cookie-1",
    };

    const first = await server.inject({
      method: "POST",
      url: "/keyed-cookie",
      headers,
      payload: {},
    });
    expect(first.statusCode).toBe(201);
    expect(first.cookies.find((cookie) => cookie.name === "session")?.value).toBe(
      "value-1",
    );

    const retry = await server.inject({
      method: "POST",
      url: "/keyed-cookie",
      headers,
      payload: {},
    });
    expect(retry.statusCode).toBe(201);
    expect(retry.headers["set-cookie"]).toEqual(first.headers["set-cookie"]);
    expect(retry.cookies.find((cookie) => cookie.name === "session")?.value).toBe(
      "value-1",
    );
    expect(cookieCalls).toBe(1);
  });

  it("rejects the same key with a different payload as a conflict", async () => {
    const server = await app();

    await server.inject({
      method: "POST",
      url: "/keyed",
      headers: { "x-test-caller": "user-1", "Idempotency-Key": "attempt-2" },
      payload: { amount: 10 },
    });

    const mismatch = await server.inject({
      method: "POST",
      url: "/keyed",
      headers: { "x-test-caller": "user-1", "Idempotency-Key": "attempt-2" },
      payload: { amount: 11 },
    });

    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.headers["content-type"]).toContain(
      "application/problem+json",
    );
    expect(keyedCalls).toBe(1);
  });

  it("rejects an in-flight duplicate with 409 and executes only once", async () => {
    const server = await app();
    let startedResolve!: () => void;
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });
    slowStarted = startedResolve;

    const first = server.inject({
      method: "POST",
      url: "/keyed-slow",
      headers: { "x-test-caller": "user-1", "Idempotency-Key": "slow-1" },
      payload: { amount: 10 },
    });
    await started;

    const duplicate = await server.inject({
      method: "POST",
      url: "/keyed-slow",
      headers: { "x-test-caller": "user-1", "Idempotency-Key": "slow-1" },
      payload: { amount: 10 },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json().type).toBe(
      "https://restaurant-pos.app/errors/idempotency-in-progress",
    );
    expect(keyedCalls).toBe(1);

    releaseSlowRequests();
    expect((await first).statusCode).toBe(200);
    expect(keyedCalls).toBe(1);
  });

  it("renews the lease while a live in-flight request is still running", async () => {
    const server = await app();
    const start = new Date("2026-12-22T12:00:00.000Z");
    vi.useFakeTimers({
      toFake: ["Date", "setInterval", "clearInterval"],
    });
    try {
      vi.setSystemTime(start);
      const key = "renew-live-lease";
      const headers = {
        "x-test-caller": "user-renew",
        "Idempotency-Key": key,
      };
      const payload = { amount: 10 };
      let startedResolve!: () => void;
      const started = new Promise<void>((resolve) => {
        startedResolve = resolve;
      });
      slowStarted = startedResolve;

      const first = server.inject({
        method: "POST",
        url: "/keyed-slow",
        headers,
        payload,
      });
      await started;

      await vi.advanceTimersByTimeAsync(ATTEMPT_LEASE_MS / 3);
      let renewedLease = start.getTime() + ATTEMPT_LEASE_MS;
      for (let poll = 0; poll < 100; poll += 1) {
        const stored = await AttemptIdempotency.findOne({ key }).lean();
        renewedLease = stored?.leaseExpiresAt?.getTime() ?? 0;
        if (renewedLease > start.getTime() + ATTEMPT_LEASE_MS) break;
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      expect(renewedLease).toBeGreaterThan(
        start.getTime() + ATTEMPT_LEASE_MS,
      );

      vi.setSystemTime(start.getTime() + ATTEMPT_LEASE_MS + 1_000);
      const duplicate = await server.inject({
        method: "POST",
        url: "/keyed-slow",
        headers,
        payload,
      });
      expect(duplicate.statusCode).toBe(409);
      expect(duplicate.json().type).toBe(
        "https://restaurant-pos.app/errors/idempotency-in-progress",
      );
      expect(keyedCalls).toBe(1);

      releaseSlowRequests();
      expect((await first).statusCode).toBe(200);
      expect(keyedCalls).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reclaims a pending attempt after its lease expires and executes the retry", async () => {
    const server = await app();
    const key = "stale-pending-1";
    const headers = {
      "x-test-caller": "user-1",
      "Idempotency-Key": key,
    };

    const first = await server.inject({
      method: "POST",
      url: "/keyed",
      headers,
      payload: { amount: 10 },
    });
    expect(first.statusCode, first.body).toBe(201);
    expect(keyedCalls).toBe(1);

    await markAttemptInFlight(key, { expired: true });

    const retry = await server.inject({
      method: "POST",
      url: "/keyed",
      headers,
      payload: { amount: 10 },
    });
    expect(retry.statusCode, retry.body).toBe(201);
    expect(retry.json()).toMatchObject({ created: 2 });
    expect(keyedCalls).toBe(2);
  });

  it("refuses to silently record the outcome of a displaced in-flight request", async () => {
    const server = await app();
    const key = "displaced-live-request";
    const headers = {
      "x-test-caller": "user-displaced",
      "Idempotency-Key": key,
    };
    const payload = { amount: 10 };
    const start = new Date("2026-12-22T12:00:00.000Z");
    vi.useFakeTimers({
      toFake: ["Date", "setInterval", "clearInterval"],
    });
    try {
      vi.setSystemTime(start);
      let firstStartedResolve!: () => void;
      const firstStarted = new Promise<void>((resolve) => {
        firstStartedResolve = resolve;
      });
      slowStarted = firstStartedResolve;
      const first = server.inject({
        method: "POST",
        url: "/keyed-slow",
        headers,
        payload,
      });
      await firstStarted;

      vi.setSystemTime(start.getTime() + ATTEMPT_LEASE_MS + 1_000);
      let retryStartedResolve!: () => void;
      const retryStarted = new Promise<void>((resolve) => {
        retryStartedResolve = resolve;
      });
      slowStarted = retryStartedResolve;
      const retry = server.inject({
        method: "POST",
        url: "/keyed-slow",
        headers,
        payload,
      });
      await retryStarted;
      expect(keyedCalls).toBe(2);

      releaseSlowRequests();
      const [firstResponse, retryResponse] = await Promise.all([first, retry]);
      expect(firstResponse.statusCode).toBe(500);
      expect(firstResponse.json().type).toBe(
        "https://restaurant-pos.app/errors/internal",
      );
      expect(retryResponse.statusCode).toBe(200);
      expect(retryResponse.json()).toEqual({ slow: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("reclaims a stale pending attempt atomically so only one concurrent retry runs", async () => {
    const server = await app();
    const key = "reclaim-concurrent";
    const headers = {
      "x-test-caller": "user-1",
      "Idempotency-Key": key,
    };
    const payload = { amount: 10 };

    let initialStartedResolve!: () => void;
    const initialStarted = new Promise<void>((resolve) => {
      initialStartedResolve = resolve;
    });
    slowStarted = initialStartedResolve;
    const initial = server.inject({
      method: "POST",
      url: "/keyed-slow",
      headers,
      payload,
    });
    await initialStarted;
    releaseSlowRequests();
    expect((await initial).statusCode).toBe(200);
    expect(keyedCalls).toBe(1);

    await markAttemptInFlight(key, { expired: true });

    let winnerStartedResolve!: () => void;
    const winnerStarted = new Promise<void>((resolve) => {
      winnerStartedResolve = resolve;
    });
    slowStarted = winnerStartedResolve;

    const attempts = [
      server.inject({
        method: "POST",
        url: "/keyed-slow",
        headers,
        payload,
      }),
      server.inject({
        method: "POST",
        url: "/keyed-slow",
        headers,
        payload,
      }),
    ];
    await winnerStarted;
    const firstSettled = await Promise.race(attempts);
    expect(firstSettled.statusCode).toBe(409);
    releaseSlowRequests();

    const responses = await Promise.all(attempts);
    expect(keyedCalls).toBe(2);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([
      200, 409,
    ]);
    const conflict = responses.find(
      (response) => response.statusCode === 409,
    );
    expect(conflict?.json().type).toBe(
      "https://restaurant-pos.app/errors/idempotency-in-progress",
    );
    const ok = responses.find((response) => response.statusCode === 200);
    expect(ok?.json()).toEqual({ slow: true });
  });

  it("replays a completed client failure unchanged", async () => {
    const server = await app();

    const first = await server.inject({
      method: "POST",
      url: "/keyed-fail",
      headers: { "x-test-caller": "user-1", "Idempotency-Key": "fail-1" },
      payload: { amount: 5 },
    });
    expect(first.statusCode).toBe(409);

    const retry = await server.inject({
      method: "POST",
      url: "/keyed-fail",
      headers: { "x-test-caller": "user-1", "Idempotency-Key": "fail-1" },
      payload: { amount: 5 },
    });
    expect(retry.statusCode).toBe(409);
    expect(retry.headers["idempotency-key"]).toBe("fail-1");
    expect(retry.json()).toEqual(first.json());
    expect(keyedFailCalls).toBe(1);
  });

  it("stores nothing when a handler refuses for validation or authorization", async () => {
    const server = await app();

    const invalid = await server.inject({
      method: "POST",
      url: "/keyed-handler-validation",
      headers: { "x-test-caller": "user-1", "Idempotency-Key": "handler-1" },
      payload: { amount: 0 },
    });
    expect(invalid.statusCode).toBe(400);
    const corrected = await server.inject({
      method: "POST",
      url: "/keyed-handler-validation",
      headers: { "x-test-caller": "user-1", "Idempotency-Key": "handler-1" },
      payload: { amount: 1 },
    });
    expect(corrected.statusCode).toBe(200);
    expect(corrected.json()).toEqual({ accepted: true });
    expect(handlerValidationCalls).toBe(2);

    const refused = await server.inject({
      method: "POST",
      url: "/keyed-unauthorized",
      headers: { "x-test-caller": "user-1", "Idempotency-Key": "unauth-1" },
      payload: {},
    });
    expect(refused.statusCode).toBe(401);
    expect(unauthorizedCalls).toBe(1);
    await expect(
      AttemptIdempotency.countDocuments({ key: "unauth-1" }),
    ).resolves.toBe(0);
    const attempts = await server.inject({
      method: "POST",
      url: "/keyed-unauthorized",
      headers: { "x-test-caller": "user-1", "Idempotency-Key": "unauth-1" },
      payload: {},
    });
    expect(attempts.statusCode).toBe(401);
    expect(unauthorizedCalls).toBe(2);
  });

  it("leaves no attempt behind on a 403 access refusal so a retry after access is granted executes", async () => {
    const server = await app();
    const headers = {
      "x-test-caller": "user-1",
      "Idempotency-Key": "access-refusal-1",
    };

    const refused = await server.inject({
      method: "POST",
      url: "/keyed-access-refusal",
      headers,
      payload: {},
    });
    expect(refused.statusCode).toBe(403);
    expect(accessRefusalCalls).toBe(1);
    await expect(
      AttemptIdempotency.countDocuments({ key: "access-refusal-1" }),
    ).resolves.toBe(0);

    accessGranted = true;
    const retry = await server.inject({
      method: "POST",
      url: "/keyed-access-refusal",
      headers,
      payload: {},
    });
    expect(retry.statusCode, retry.body).toBe(200);
    expect(retry.json()).toEqual({ allowed: true });
    expect(accessRefusalCalls).toBe(2);
  });

  it("stores and replays a 403 domain decline unchanged", async () => {
    const server = await app();
    const headers = {
      "x-test-caller": "user-1",
      "Idempotency-Key": "domain-decline-1",
    };

    const declined = await server.inject({
      method: "POST",
      url: "/keyed-domain-decline",
      headers,
      payload: {},
    });
    expect(declined.statusCode).toBe(403);
    expect(domainDeclineCalls).toBe(1);

    const retry = await server.inject({
      method: "POST",
      url: "/keyed-domain-decline",
      headers,
      payload: {},
    });
    expect(retry.statusCode).toBe(403);
    expect(retry.headers["idempotency-key"]).toBe("domain-decline-1");
    expect(retry.json()).toEqual(declined.json());
    expect(domainDeclineCalls).toBe(1);
  });

  it("stores a transactional outcome with the domain write and rolls both back on abort", async () => {
    const server = await app();
    const abortHeaders = {
      "x-test-caller": "user-tx",
      "Idempotency-Key": "tx-abort-1",
    };

    const aborted = await server.inject({
      method: "POST",
      url: "/keyed-transactional",
      headers: abortHeaders,
      payload: { abort: true },
    });
    expect(aborted.statusCode).toBe(409);
    expect(await TransactionalProbe.countDocuments({})).toBe(0);

    const abortRetry = await server.inject({
      method: "POST",
      url: "/keyed-transactional",
      headers: abortHeaders,
      payload: { abort: true },
    });
    expect(abortRetry.statusCode).toBe(409);
    expect(abortRetry.json()).toEqual(aborted.json());
    expect(transactionalCalls).toBe(1);
    expect(await TransactionalProbe.countDocuments({})).toBe(0);

    const commitHeaders = {
      "x-test-caller": "user-tx",
      "Idempotency-Key": "tx-commit-1",
    };
    const committed = await server.inject({
      method: "POST",
      url: "/keyed-transactional",
      headers: commitHeaders,
      payload: { abort: false },
    });
    expect(committed.statusCode).toBe(201);
    expect(await TransactionalProbe.countDocuments({})).toBe(1);

    const commitRetry = await server.inject({
      method: "POST",
      url: "/keyed-transactional",
      headers: commitHeaders,
      payload: { abort: false },
    });
    expect(commitRetry.statusCode).toBe(201);
    expect(commitRetry.body).toBe(committed.body);
    expect(transactionalCalls).toBe(2);
    expect(await TransactionalProbe.countDocuments({})).toBe(1);
  });

  it("replays a committed transactional outcome after a lost reply", async () => {
    const server = await app();
    const headers = {
      "x-test-caller": "user-tx",
      "Idempotency-Key": "tx-lost-reply-1",
    };

    const lost = await server.inject({
      method: "POST",
      url: "/keyed-transactional",
      headers: { ...headers, "x-test-fail-response": "1" },
      payload: { abort: false },
    });
    expect(lost.statusCode).toBe(409);
    expect(transactionalCalls).toBe(1);
    expect(await TransactionalProbe.countDocuments({})).toBe(1);

    const retry = await server.inject({
      method: "POST",
      url: "/keyed-transactional",
      headers,
      payload: { abort: false },
    });
    expect(retry.statusCode).toBe(201);
    expect(retry.json()).toEqual({ probe: 1 });
    expect(transactionalCalls).toBe(1);
    expect(await TransactionalProbe.countDocuments({})).toBe(1);
  });

  it("replays a committed transactional outcome after an internal server failure", async () => {
    const server = await app();
    const headers = {
      "x-test-caller": "user-tx",
      "Idempotency-Key": "tx-internal-failure-1",
    };

    const lost = await server.inject({
      method: "POST",
      url: "/keyed-transactional",
      headers: { ...headers, "x-test-fail-response": "internal" },
      payload: { abort: false },
    });
    expect(lost.statusCode).toBe(500);
    expect(lost.body).not.toContain('"probe":1');
    expect(transactionalCalls).toBe(1);
    expect(await TransactionalProbe.countDocuments({})).toBe(1);

    const retry = await server.inject({
      method: "POST",
      url: "/keyed-transactional",
      headers,
      payload: { abort: false },
    });
    expect(retry.statusCode).toBe(201);
    expect(retry.json()).toEqual({ probe: 1 });
    expect(transactionalCalls).toBe(1);
    expect(await TransactionalProbe.countDocuments({})).toBe(1);
  });

  it("replays a committed non-transactional outcome after an internal server failure", async () => {
    const server = await app();
    const headers = {
      "x-test-caller": "user-1",
      "Idempotency-Key": "non-tx-internal-failure-1",
    };

    const lost = await server.inject({
      method: "POST",
      url: "/keyed",
      headers: { ...headers, "x-test-fail-response": "internal" },
      payload: { amount: 5 },
    });
    expect(lost.statusCode).toBe(500);
    expect(keyedCalls).toBe(1);

    const retry = await server.inject({
      method: "POST",
      url: "/keyed",
      headers,
      payload: { amount: 5 },
    });
    expect(retry.statusCode).toBe(201);
    expect(retry.json()).toEqual({ created: 1, body: { amount: 5 } });
    expect(keyedCalls).toBe(1);
  });

  it("leaves an uncommitted internal server failure open so the same-key retry runs", async () => {
    const server = await app();

    const first = await server.inject({
      method: "POST",
      url: "/keyed-throw",
      headers: { "x-test-caller": "user-1", "Idempotency-Key": "throw-1" },
      payload: { amount: 5 },
    });
    expect(first.statusCode).toBe(500);

    const retry = await server.inject({
      method: "POST",
      url: "/keyed-throw",
      headers: { "x-test-caller": "user-1", "Idempotency-Key": "throw-1" },
      payload: { amount: 5 },
    });
    expect(retry.statusCode).toBe(201);
    expect(retry.json()).toEqual({ recovered: true });
    expect(keyedThrowCalls).toBe(2);
  });

  it("stores nothing when validation or a missing key stops the request before execution", async () => {
    const server = await app();

    const invalid = await server.inject({
      method: "POST",
      url: "/keyed-validated",
      headers: { "x-test-caller": "user-1", "Idempotency-Key": "validated-1" },
      payload: { amount: "not-a-number" },
    });
    expect(invalid.statusCode).toBe(400);
    expect(validatedCalls).toBe(0);

    const valid = await server.inject({
      method: "POST",
      url: "/keyed-validated",
      headers: { "x-test-caller": "user-1", "Idempotency-Key": "validated-1" },
      payload: { amount: 7 },
    });
    expect(valid.statusCode).toBe(200);
    expect(valid.json()).toEqual({ accepted: 7 });
    expect(validatedCalls).toBe(1);

    const missingKey = await server.inject({
      method: "POST",
      url: "/keyed",
      headers: { "x-test-caller": "user-1" },
      payload: { amount: 3 },
    });
    expect(missingKey.statusCode).toBe(400);
    const afterMissing = await server.inject({
      method: "POST",
      url: "/keyed",
      headers: { "x-test-caller": "user-1", "Idempotency-Key": "after-1" },
      payload: { amount: 3 },
    });
    expect(afterMissing.statusCode).toBe(201);
    expect(keyedCalls).toBe(1);
  });

  it("scopes attempts by caller and binds public attempts to normalized email", async () => {
    const server = await app();

    const first = await server.inject({
      method: "POST",
      url: "/keyed",
      headers: { "x-test-caller": "user-1", "Idempotency-Key": "shared-key" },
      payload: { amount: 10 },
    });
    const otherCaller = await server.inject({
      method: "POST",
      url: "/keyed",
      headers: { "x-test-caller": "user-2", "Idempotency-Key": "shared-key" },
      payload: { amount: 10 },
    });
    expect(first.statusCode).toBe(201);
    expect(otherCaller.statusCode).toBe(201);
    expect(otherCaller.json()).not.toEqual(first.json());

    const signup = await server.inject({
      method: "POST",
      url: "/public-signup",
      headers: { "Idempotency-Key": "signup-key" },
      payload: { email: "  Person@Example.com " },
    });
    const signupRetry = await server.inject({
      method: "POST",
      url: "/public-signup",
      headers: { "Idempotency-Key": "signup-key" },
      payload: { email: "  Person@Example.com " },
    });
    const otherPerson = await server.inject({
      method: "POST",
      url: "/public-signup",
      headers: { "Idempotency-Key": "signup-key" },
      payload: { email: "other@example.com" },
    });
    expect(signup.statusCode).toBe(200);
    expect(signupRetry.statusCode).toBe(200);
    expect(signupRetry.json()).toEqual(signup.json());
    expect(otherPerson.statusCode).toBe(200);
    expect(signupCalls).toBe(2);
  });

  it("covers a self-service channel on the same rail with canonical body matching", async () => {
    const server = await app();

    const first = await server.inject({
      method: "POST",
      url: "/self-order",
      headers: { "Idempotency-Key": "self-1" },
      payload: { tableId: "t-1", items: 2 },
    });
    const retry = await server.inject({
      method: "POST",
      url: "/self-order",
      headers: { "Idempotency-Key": "self-1" },
      payload: { items: 2, tableId: "t-1" },
    });

    expect(first.statusCode).toBe(200);
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toEqual(first.json());
    expect(selfOrderCalls).toBe(1);
  });

  it("replays a completed outcome even when the retry carries a stale version", async () => {
    const server = await app();

    const first = await server.inject({
      method: "POST",
      url: "/keyed-versioned",
      headers: {
        "x-test-caller": "user-1",
        "Idempotency-Key": "version-1",
        "x-version": "current",
      },
      payload: { amount: 10 },
    });
    const retry = await server.inject({
      method: "POST",
      url: "/keyed-versioned",
      headers: {
        "x-test-caller": "user-1",
        "Idempotency-Key": "version-1",
        "x-version": "stale",
      },
      payload: { amount: 10 },
    });

    expect(first.statusCode).toBe(201);
    expect(retry.statusCode).toBe(201);
    expect(retry.json()).toEqual(first.json());
    expect(versionedCalls).toBe(1);
  });

  it("still replays a completed attempt after its lease window has passed", async () => {
    const server = await app();
    const start = new Date("2026-12-22T12:00:00.000Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(start);
      const headers = {
        "x-test-caller": "user-1",
        "Idempotency-Key": "completed-past-lease-1",
      };
      const first = await server.inject({
        method: "POST",
        url: "/keyed",
        headers,
        payload: { amount: 10 },
      });
      expect(first.statusCode, first.body).toBe(201);
      expect(keyedCalls).toBe(1);

      vi.setSystemTime(start.getTime() + ATTEMPT_LEASE_MS + 1_000);
      const retry = await server.inject({
        method: "POST",
        url: "/keyed",
        headers,
        payload: { amount: 10 },
      });
      expect(retry.statusCode).toBe(201);
      expect(retry.json()).toEqual(first.json());
      expect(keyedCalls).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("treats an attempt as new after the 24-hour expiry", async () => {
    const server = await app();
    const start = new Date("2026-12-22T12:00:00.000Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(start);
      const first = await server.inject({
        method: "POST",
        url: "/keyed",
        headers: { "x-test-caller": "user-1", "Idempotency-Key": "expired-1" },
        payload: { amount: 10 },
      });
      expect(first.statusCode).toBe(201);
      expect(keyedCalls).toBe(1);

      vi.setSystemTime(start.getTime() + 24 * 60 * 60 * 1000 + 1000);
      const afterExpiry = await server.inject({
        method: "POST",
        url: "/keyed",
        headers: { "x-test-caller": "user-1", "Idempotency-Key": "expired-1" },
        payload: { amount: 10 },
      });
      expect(afterExpiry.statusCode).toBe(201);
      expect(afterExpiry.json()).toMatchObject({ created: 2 });
      expect(keyedCalls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets natural routes replay an optional key and leaves unmigrated routes untouched", async () => {
    const server = await app();

    const naturalNoKey = await server.inject({
      method: "POST",
      url: "/natural",
      payload: {},
    });
    const naturalWithKey = await server.inject({
      method: "POST",
      url: "/natural",
      headers: { "Idempotency-Key": "natural-1" },
      payload: {},
    });
    const naturalReplay = await server.inject({
      method: "POST",
      url: "/natural",
      headers: { "Idempotency-Key": "natural-1" },
      payload: {},
    });
    const legacy = await server.inject({
      method: "POST",
      url: "/legacy",
      headers: { "Idempotency-Key": "legacy-1" },
      payload: {},
    });
    const legacyAgain = await server.inject({
      method: "POST",
      url: "/legacy",
      headers: { "Idempotency-Key": "legacy-1" },
      payload: {},
    });

    expect(naturalNoKey.statusCode).toBe(200);
    expect(naturalNoKey.json()).toEqual({ calls: 1 });
    expect(naturalWithKey.json()).toEqual({ calls: 2 });
    expect(naturalReplay.json()).toEqual({ calls: 2 });
    expect(naturalCalls).toBe(2);
    expect(legacy.json()).toEqual({ calls: 1 });
    expect(legacyAgain.json()).toEqual({ calls: 2 });
    expect(legacyCalls).toBe(2);
  });
});
