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

interface SharedAttempt {
  promise: Promise<unknown>;
  /** True when the outcome is unknown, so a later retry must reuse this key. */
  retainKey: boolean;
  pendingCallers: number;
}

/**
 * One intentional act's key and the request currently shared by its callers.
 * The shared attempt stays attachable until every caller settles; a completed
 * server answer then releases the key, while an unknown outcome keeps it for
 * a later retry.
 */
class KeyedAct {
  private sharedAttempt: SharedAttempt | null = null;
  private readonly signature: string;
  private readonly key: string;

  constructor(signature: string, key: string) {
    this.signature = signature;
    this.key = key;
  }

  run<T>(
    operation: ServiceOperation,
    run: (headers: Record<string, string>) => Promise<T>,
  ): Promise<T> {
    let attempt = this.sharedAttempt;
    if (!attempt) {
      attempt = {
        promise: Promise.resolve(),
        retainKey: false,
        pendingCallers: 0,
      };
      this.sharedAttempt = attempt;
      attempt.promise = this.execute(attempt, operation, run);
    }
    return this.attach<T>(attempt);
  }

  private async execute<T>(
    attempt: SharedAttempt,
    operation: ServiceOperation,
    run: (headers: Record<string, string>) => Promise<T>,
  ): Promise<T> {
    try {
      const result = await run({ [IDEMPOTENCY_KEY_HEADER]: this.key });
      attempt.retainKey = false;
      return result;
    } catch (error) {
      const failure = toServiceRequestError(error, operation);
      attempt.retainKey = shouldKeepIdempotencyKey(failure);
      throw failure;
    }
  }

  private attach<T>(attempt: SharedAttempt): Promise<T> {
    attempt.pendingCallers += 1;
    const result = attempt.promise.then(
      (value) => {
        this.settleCaller(attempt);
        return value;
      },
      (error: unknown) => {
        this.settleCaller(attempt);
        throw error;
      },
    );
    // Signature-keyed storage holds one result type per act; every caller
    // sharing the attempt settles with the initiating caller's T.
    return result as Promise<T>;
  }

  private settleCaller(attempt: SharedAttempt): void {
    attempt.pendingCallers -= 1;
    if (attempt.pendingCallers > 0) return;
    this.sharedAttempt = null;
    if (attempt.retainKey) return;
    if (keyedActs.get(this.signature) === this) {
      keyedActs.delete(this.signature);
    }
  }
}

const keyedActs = new Map<string, KeyedAct>();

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
  let act = keyedActs.get(signature);
  if (!act) {
    act = new KeyedAct(signature, createIdempotencyKey());
    keyedActs.set(signature, act);
  }
  return act.run(operation, run);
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
