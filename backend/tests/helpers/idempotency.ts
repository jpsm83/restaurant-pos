/**
 * Attempt-idempotency helpers for route tests (ADR-0020).
 */
import { Types } from "mongoose";

/**
 * Authorization headers for a route test call. Staff Pay is a keyed write, so
 * it gets a fresh Idempotency-Key per call unless the test supplies one to
 * exercise replay or conflict.
 */
export function testRequestHeaders(
  url: string,
  authorization: string,
  idempotencyKey?: string,
): Record<string, string> {
  return {
    authorization,
    ...(url === "/api/v1/payments"
      ? {
          "Idempotency-Key":
            idempotencyKey ?? new Types.ObjectId().toString(),
        }
      : {}),
  };
}
