/**
 * Shared attempt-idempotency rail at the HTTP seam (ADR-0020).
 */
import Fastify, { type FastifyInstance } from "fastify";
import { beforeEach, describe, expect, it } from "vitest";
import mongoose from "mongoose";

import { conflict } from "../../src/errors/appError.ts";
import { registerProblemDetailsHandler } from "../../src/errors/problemDetails.ts";
import { registerAttemptIdempotency } from "../../src/idempotency/attemptRail.ts";

let keyedCalls = 0;
let keyedFailCalls = 0;
let keyedThrowCalls = 0;
let naturalCalls = 0;
let legacyCalls = 0;
let signupCalls = 0;
let releaseSlow: (() => void) | null = null;
let slowStarted: (() => void) | null = null;
let currentApp: FastifyInstance | null = null;

async function attemptCount(): Promise<number> {
  const collections = mongoose.connection.collections;
  let total = 0;
  for (const collection of Object.values(collections)) {
    if (collection.collectionName.toLowerCase().includes("attempt")) {
      total += await collection.countDocuments();
    }
  }
  return total;
}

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

  app.post(
    "/keyed",
    { config: { idempotency: "keyed" } },
    async (req, reply) => {
      keyedCalls += 1;
      return reply.code(201).send({ created: keyedCalls, body: req.body });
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
    "/keyed-throw",
    { config: { idempotency: "keyed" } },
    async () => {
      keyedThrowCalls += 1;
      throw new Error("boom");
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
    "/keyed-slow",
    { config: { idempotency: "keyed" } },
    async () => {
      keyedCalls += 1;
      slowStarted?.();
      await new Promise<void>((resolve) => {
        releaseSlow = resolve;
      });
      return { slow: true };
    },
  );

  app.post(
    "/public-signup",
    { config: { idempotency: "keyed" } },
    async (req) => {
      signupCalls += 1;
      return { signedUp: req.body };
    },
  );

  await app.ready();
  return app;
}

function resetCounters(): void {
  keyedCalls = 0;
  keyedFailCalls = 0;
  keyedThrowCalls = 0;
  naturalCalls = 0;
  legacyCalls = 0;
  signupCalls = 0;
  releaseSlow = null;
  slowStarted = null;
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
    expect(await attemptCount()).toBe(0);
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
    expect(keyedCalls).toBe(1);

    releaseSlow?.();
    expect((await first).statusCode).toBe(200);
    expect(keyedCalls).toBe(1);
  });

  it("replays a completed failure and stores the attempt for 24 hours", async () => {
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

    const stored = await mongoose.connection.collection(
      "attemptidempotencies",
    ).findOne({ key: "fail-1" });
    expect(stored).toMatchObject({
      caller: "user:user-1",
      method: "POST",
      key: "fail-1",
      state: "completed",
      responseStatus: 409,
    });
    expect(typeof stored?.route).toBe("string");
    expect(typeof stored?.fingerprint).toBe("string");
    expect(stored?.responseBody).toBe(first.body);
    const ttlMs =
      (stored?.expiresAt as Date).getTime() - Date.now();
    expect(ttlMs).toBeGreaterThan(23 * 60 * 60 * 1000);
    expect(ttlMs).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
  });

  it("releases an uncommitted failure so the same key can run again", async () => {
    const server = await app();

    const first = await server.inject({
      method: "POST",
      url: "/keyed-throw",
      headers: { "x-test-caller": "user-1", "Idempotency-Key": "throw-1" },
      payload: { amount: 5 },
    });
    expect(first.statusCode).toBe(500);
    expect(keyedThrowCalls).toBe(1);
    expect(await attemptCount()).toBe(0);

    const retry = await server.inject({
      method: "POST",
      url: "/keyed-throw",
      headers: { "x-test-caller": "user-1", "Idempotency-Key": "throw-1" },
      payload: { amount: 5 },
    });
    expect(retry.statusCode).toBe(500);
    expect(keyedThrowCalls).toBe(2);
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
    expect(otherPerson.statusCode).toBe(200);
    expect(signupCalls).toBe(2);
    const storedSignup = await mongoose.connection
      .collection("attemptidempotencies")
      .findOne({ key: "signup-key", caller: "email:person@example.com" });
    expect(storedSignup).not.toBeNull();
  });

  it("treats an expired stored attempt as a new attempt", async () => {
    const server = await app();
    await mongoose.connection.collection("attemptidempotencies").insertOne({
      caller: "user:user-1",
      method: "POST",
      route: "/keyed",
      key: "expired-1",
      fingerprint: "stale-fingerprint",
      state: "completed",
      responseStatus: 201,
      responseBody: '{"cached":true}',
      responseContentType: "application/json",
      expiresAt: new Date(Date.now() - 1000),
    });

    const response = await server.inject({
      method: "POST",
      url: "/keyed",
      headers: { "x-test-caller": "user-1", "Idempotency-Key": "expired-1" },
      payload: { amount: 10 },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ created: 1 });
    expect(keyedCalls).toBe(1);
  });

  it("lets natural and not-yet-migrated routes succeed without a key", async () => {
    const server = await app();

    const natural = await server.inject({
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
    const legacy = await server.inject({
      method: "POST",
      url: "/legacy",
      headers: { "Idempotency-Key": "legacy-1" },
      payload: {},
    });

    expect(natural.statusCode).toBe(200);
    expect(naturalWithKey.statusCode).toBe(200);
    expect(legacy.statusCode).toBe(200);
    expect(naturalCalls).toBe(2);
    expect(legacyCalls).toBe(1);
  });
});
