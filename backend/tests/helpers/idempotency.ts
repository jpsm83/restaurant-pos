/**
 * Attempt-idempotency helpers for route tests (ADR-0020).
 */
import { Types } from "mongoose";
import AttemptIdempotency from "../../src/models/attemptIdempotency.ts";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Authorization headers for a route test call, carrying a fresh
 * Idempotency-Key on mutating requests unless the test supplies one to
 * exercise replay or conflict.
 */
export function testRequestHeaders(
  method: string,
  authorization: string,
  idempotencyKey?: string,
): Record<string, string> {
  return {
    authorization,
    ...(MUTATING_METHODS.has(method.toUpperCase())
      ? {
          "Idempotency-Key":
            idempotencyKey ?? new Types.ObjectId().toString(),
        }
      : {}),
  };
}

/**
 * Turn a completed attempt back into an in-flight one so a test can prove a
 * same-key duplicate is refused while still running.
 */
export async function markAttemptInFlight(key: string): Promise<void> {
  await AttemptIdempotency.updateOne(
    { key },
    {
      $set: { state: "pending" },
      $unset: {
        responseStatus: 1,
        responseBody: 1,
        responseContentType: 1,
      },
    },
  );
}
