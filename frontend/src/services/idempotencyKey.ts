/**
 * Shared attempt-idempotency primitives for first-party HTTP writes (ADR-0020).
 *
 * The HTTP layer uses them to key each write by default; a flow that controls
 * retries itself (such as staff-tab, handover, Send, or POS Pay) reuses one
 * key per intentional attempt until a settled outcome. Concurrent callers for
 * the same act signature share one in-flight request and its outcome.
 */
import { isOpenAttemptFailure } from "restaurant-pos-packages/utils/idempotency";
import { toServiceRequestError, type ServiceOperation } from "./serviceErrors";

export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";

/** Problem-type slug the rail returns while a same-key attempt is running. */
export const IDEMPOTENCY_IN_PROGRESS_PROBLEM_SLUG =
  "idempotency-in-progress";

/**
 * Whether a failed keyed write left the outcome unknown, so the client keeps
 * its key for the retry. Transport drops, timeouts, gateway/server failures
 * (including an internal 500 after a committed write), and in-flight
 * duplicates are open; a completed definitive answer settles it.
 */
export function shouldKeepIdempotencyKey(failure: {
  status?: number;
  problemType?: string;
}): boolean {
  if (isOpenAttemptFailure(failure.status)) return true;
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
 * A key lease identifies the attempt generation that owns a signature's key,
 * so callers settling from an earlier generation cannot release the key of a
 * newer one.
 */
interface KeyLease {
  key: string;
}

interface SharedAttempt {
  lease: KeyLease;
  promise: Promise<unknown>;
  keepKey: boolean;
  pendingCallers: number;
}

/**
 * Per-signature state: the key lease for the intentional act and the request
 * currently shared by concurrent callers. A completed server answer releases
 * its key once every attached caller settles; an unknown outcome keeps the
 * lease so a retry reuses the key. Interleaving another act leaves this state
 * untouched.
 */
interface KeyedActState {
  lease: KeyLease;
  inFlight: SharedAttempt | null;
}

const actStates = new Map<string, KeyedActState>();

async function executeAttempt<T>(
  signature: string,
  attempt: SharedAttempt,
  operation: ServiceOperation,
  run: (headers: Record<string, string>) => Promise<T>,
): Promise<T> {
  try {
    const result = await run({
      [IDEMPOTENCY_KEY_HEADER]: attempt.lease.key,
    });
    attempt.keepKey = false;
    return result;
  } catch (error) {
    const failure = toServiceRequestError(error, operation);
    attempt.keepKey = shouldKeepIdempotencyKey(failure);
    throw failure;
  } finally {
    const state = actStates.get(signature);
    if (state?.inFlight === attempt) {
      state.inFlight = null;
    }
  }
}

/**
 * Attach one caller to a shared attempt. Its key stays available until every
 * attached caller has settled; an unknown outcome then keeps the key for a
 * later retry.
 */
function joinAttempt<T>(
  signature: string,
  attempt: SharedAttempt,
): Promise<T> {
  attempt.pendingCallers += 1;
  const settle = () => {
    attempt.pendingCallers -= 1;
    if (attempt.pendingCallers > 0) return;
    if (attempt.keepKey) return;
    const state = actStates.get(signature);
    if (state?.lease === attempt.lease) {
      actStates.delete(signature);
    }
  };
  // Signature-keyed state erases the result type; every caller sharing the
  // attempt settles with the initiating caller's T.
  return (attempt.promise as Promise<T>).then(
    (result) => {
      settle();
      return result;
    },
    (error: unknown) => {
      settle();
      throw error;
    },
  );
}

/**
 * Run one keyed write with the key minted for its intentional act. A retry of
 * the same signature reuses the open key until a completed answer settles it,
 * and concurrent callers share one in-flight request and key.
 */
export function runKeyedAttempt<T>(
  signature: string,
  operation: ServiceOperation,
  run: (headers: Record<string, string>) => Promise<T>,
): Promise<T> {
  const state = actStates.get(signature);
  if (state?.inFlight) return joinAttempt<T>(signature, state.inFlight);

  const lease: KeyLease = {
    key: state?.lease.key ?? createIdempotencyKey(),
  };
  const attempt: SharedAttempt = {
    lease,
    promise: Promise.resolve(),
    keepKey: false,
    pendingCallers: 0,
  };
  actStates.set(signature, { lease, inFlight: attempt });
  attempt.promise = executeAttempt(signature, attempt, operation, run);
  return joinAttempt<T>(signature, attempt);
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
