/**
 * Attempt-idempotency helpers for route tests (ADR-0020).
 */
import { Types } from "mongoose";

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
