/**
 * Shared attempt-idempotency primitives for first-party HTTP writes (ADR-0020).
 *
 * The HTTP layer uses them to key each write by default; a flow that controls
 * retries itself (such as POS Pay) mints one key per intentional attempt from
 * the same generator and reuses it until a settled outcome.
 */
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
  if (failure.status === 408 || failure.status >= 500) return true;
  return (
    failure.status === 409 &&
    failure.problemType?.endsWith(
      `/${IDEMPOTENCY_IN_PROGRESS_PROBLEM_SLUG}`,
    ) === true
  );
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
