/**
 * Shared attempt-idempotency primitives for first-party HTTP writes (ADR-0020).
 *
 * The HTTP layer uses them to key each write by default; a flow that controls
 * retries itself (such as staff-tab, handover, Send, or POS Pay) reuses one
 * key per intentional attempt until a settled outcome.
 */
import { toServiceRequestError, type ServiceOperation } from "./serviceErrors";

export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";

/** Problem-type slug the rail returns while a same-key attempt is running. */
export const IDEMPOTENCY_IN_PROGRESS_PROBLEM_SLUG =
  "idempotency-in-progress";

/**
 * Whether a failed keyed write left the outcome unknown, so the client keeps
 * its key for the retry. Transport drops, timeouts, gateway/server failures,
 * and in-flight duplicates are open; a completed server answer settles it.
 */
export function shouldKeepIdempotencyKey(failure: {
  status?: number;
  problemType?: string;
}): boolean {
  if (failure.status === undefined) return true;
  // A completed application 500 problem is a settled answer; retrying it with
  // the same key would replay the stored failure for 24 hours.
  if (failure.status === 500 && failure.problemType?.endsWith("/internal")) {
    return false;
  }
  if (failure.status === 408 || failure.status >= 500) return true;
  return (
    failure.status === 409 &&
    failure.problemType?.endsWith(
      `/${IDEMPOTENCY_IN_PROGRESS_PROBLEM_SLUG}`,
    ) === true
  );
}

/**
 * Key-order-independent JSON for an intentional act's payload, so a retry of
 * the same payload reuses its attempt key and a corrected payload mints a new
 * one.
 */
export function attemptPayloadSignature(payload: unknown): string {
  const canonicalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value !== null && typeof value === "object") {
      const record = value as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(record)
          .sort()
          .map((key) => [key, canonicalize(record[key])]),
      );
    }
    return value;
  };
  return JSON.stringify(canonicalize(payload));
}

/**
 * Keys of intentional acts whose outcome is still unknown, indexed by act
 * signature. A completed server answer releases its key; an unknown outcome
 * keeps it so the same act's retry replays the first response. Interleaving
 * another act leaves this one's key untouched.
 */
const openAttemptKeys = new Map<string, string>();

/**
 * Run one keyed write with the key minted for its intentional act. A retry of
 * the same signature reuses the open key until a completed answer settles it.
 */
export async function runKeyedAttempt<T>(
  signature: string,
  operation: ServiceOperation,
  run: (headers: Record<string, string>) => Promise<T>,
): Promise<T> {
  const key = openAttemptKeys.get(signature) ?? createIdempotencyKey();
  openAttemptKeys.set(signature, key);
  try {
    const result = await run({ [IDEMPOTENCY_KEY_HEADER]: key });
    if (openAttemptKeys.get(signature) === key) {
      openAttemptKeys.delete(signature);
    }
    return result;
  } catch (error) {
    const failure = toServiceRequestError(error, operation);
    if (
      openAttemptKeys.get(signature) === key &&
      !shouldKeepIdempotencyKey(failure)
    ) {
      openAttemptKeys.delete(signature);
    }
    throw failure;
  }
}

export function createIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.getRandomValues === "function"
  ) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex
    .slice(6, 8)
    .join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
}
