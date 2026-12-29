/**
 * Global test setup file
 * Runs before each test file
 * Uses MongoMemoryReplSet to support MongoDB transactions
 */

// Load environment variables from .env file
import { config } from "dotenv";
import { resolve } from "path";
config({ path: resolve(process.cwd(), "..", ".env") });

// Route and domain suites that build email links or receipt review links need
// a trusted app base URL; tests that exercise missing-URL failure stub it empty.
if (!process.env.APP_BASE_URL?.trim()) {
  process.env.APP_BASE_URL = "https://app.example.com";
}

import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose from "mongoose";
import { beforeAll, afterAll, afterEach } from "vitest";
import type { FastifyInstance } from "fastify";
import { AUTH_CONFIG } from "../src/auth/config.ts";
import {
  readRefreshSessionVersionForUser,
  signAccessToken,
} from "../src/auth/issueSession.ts";
import type { AuthSession } from "../src/auth/types.ts";
import RefreshSession from "../src/models/refreshSession.ts";

let mongoReplSet: MongoMemoryReplSet | null = null;
let testApp: FastifyInstance | null = null;

/**
 * Wait until the in-memory replica set has elected a PRIMARY.
 * Avoids intermittent transaction / catalog errors right after `connect()`.
 */
async function waitForReplicaSetPrimary(
  maxWaitMs = 30_000,
  pollMs = 50,
) {
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error("Mongoose has no database handle after connect");
  }
  const started = Date.now();
  while (Date.now() - started < maxWaitMs) {
    try {
      const status = (await db.admin().command({ replSetGetStatus: 1 })) as {
        members?: Array<{ stateStr?: string }>;
      };
      const hasPrimary =
        Array.isArray(status.members) &&
        status.members.some((m) => m.stateStr === "PRIMARY");
      if (hasPrimary) {
        await db.admin().command({ ping: 1 });
        return;
      }
    } catch {
      // Repl set or command not ready yet
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  throw new Error(
    `MongoDB replica set: no PRIMARY after ${maxWaitMs}ms (transactions need a primary)`,
  );
}

/**
 * Wait until every registered model has finished creating its indexes.
 *
 * Model compilation starts index builds in the background, and a write that
 * races one fails with "Unable to write to collection ... due to catalog
 * changes; please retry". Route models can be registered after the test file
 * imports, so this is also called whenever the app graph is built.
 */
export async function waitForModelIndexes(): Promise<void> {
  await Promise.all(
    Object.values(mongoose.models).map((model) => model.init()),
  );
}

/**
 * Get the test Fastify app instance (creates one if needed)
 */
export async function getTestApp(): Promise<FastifyInstance> {
  if (!testApp) {
    // Dynamic import so `vi.mock` on communications modules runs before the server graph loads.
    const { buildApp } = await import("../src/server.ts");
    testApp = await buildApp({ logger: false, skipDb: true });
    testApp.addHook("preSerialization", async (req, _reply, payload) => {
      if (req.headers["x-test-fail-response"] === "1") {
        throw new Error("Simulated lost reply after commit");
      }
      return payload;
    });
    await waitForModelIndexes();
  }
  return testApp;
}

/**
 * Sign an access token bound to a live refresh session for this account.
 * Route tests that present a bearer stay authenticated; a token with no
 * session id is refused by access-token acceptance.
 */
export async function signAccessTokenForLiveSession(
  app: FastifyInstance,
  session: AuthSession,
): Promise<string> {
  const refreshSessionVersion =
    (await readRefreshSessionVersionForUser(session.id)) ?? 0;
  const expiresAt = new Date(
    Date.now() + AUTH_CONFIG.COOKIE_MAX_AGE_SECONDS * 1000,
  );
  const mode = session.mode ?? "customer";
  const stored = await RefreshSession.create({
    accountId: session.id,
    accountType: session.type,
    refreshSessionVersion,
    mode,
    expiresAt,
    revoked: false,
  });
  return signAccessToken(app, { ...session, mode }, String(stored._id));
}

/**
 * Generate a valid JWT token for testing auth-protected routes
 * @param session - The auth session to encode in the token
 * @returns Bearer token string ready to use in Authorization header
 */
export async function generateTestToken(session: AuthSession): Promise<string> {
  const app = await getTestApp();
  const token = await signAccessTokenForLiveSession(app, session);
  return `Bearer ${token}`;
}

/**
 * Force creation of a fresh app (useful when mocks need to be applied)
 * Call this in beforeAll of test files that use vi.mock
 */
export async function resetTestApp(): Promise<void> {
  if (testApp) {
    await testApp.close();
    testApp = null;
  }
}

/**
 * Start MongoDB Memory Replica Set and connect mongoose
 * Replica set is required for transaction support
 */
beforeAll(async () => {
  // Create in-memory MongoDB replica set for transaction support
  mongoReplSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
  });
  const mongoUri = mongoReplSet.getUri();
  
  // Connect mongoose to in-memory replica set
  await mongoose.connect(mongoUri);
  await waitForReplicaSetPrimary();
  // In-memory mongo defaults to very short lock waits; under CI load this spuriously fails txns/tests.
  try {
    await mongoose.connection.db?.admin().command({
      setParameter: 1,
      maxTransactionLockRequestTimeoutMillis: 500,
    } as Record<string, unknown>);
  } catch {
    // Non-fatal if repl set build forbids setParameter
  }
  // Index builds from models imported by the test file must finish before any
  // test writes, otherwise the write can fail on the in-flight catalog change.
  await waitForModelIndexes();
});

/**
 * Clean up collections after each test
 */
afterEach(async () => {
  if (mongoose.connection.readyState === 1) {
    const collections = mongoose.connection.collections;
    for (const key in collections) {
      await collections[key].deleteMany({});
    }
  }
});

/**
 * Disconnect and stop MongoDB Memory Replica Set
 */
afterAll(async () => {
  if (testApp) {
    await testApp.close();
    testApp = null;
  }
  if (mongoose.connection.readyState === 1) {
    await mongoose.disconnect();
  }
  if (mongoReplSet) {
    await mongoReplSet.stop();
  }
});
