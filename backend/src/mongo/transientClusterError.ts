import { MongoServerError } from "mongodb";

/**
 * Raised when a transactional write loses a unique-key race and retrying the
 * whole transaction can observe the winner. Treated as a transient cluster
 * error by `runTxnWithTransientRetry`.
 */
export class RetryableTransactionConflictError extends Error {
  constructor(message = "Retryable transaction conflict") {
    super(message);
    this.name = "RetryableTransactionConflictError";
  }
}

/**
 * True when the server could not confirm whether a commit landed. The commit
 * may be retried on the same session, but the whole transaction callback must
 * not run again because the first commit may already have succeeded.
 */
export function isUnknownTransactionCommitResult(err: unknown): boolean {
  if (err instanceof MongoServerError) {
    if (typeof err.hasErrorLabel === "function") {
      return err.hasErrorLabel("UnknownTransactionCommitResult");
    }
  }
  return false;
}

/**
 * True for errors that may succeed if the same transactional work is retried.
 * Common with MongoMemoryReplSet and rare with a stable replica set / standalone.
 */
export function isTransientMongoClusterError(err: unknown): boolean {
  if (err instanceof RetryableTransactionConflictError) return true;
  if (err instanceof MongoServerError) {
    if (typeof err.hasErrorLabel === "function") {
      if (
        err.hasErrorLabel("TransientTransactionError") ||
        err.hasErrorLabel("UnknownTransactionCommitResult")
      ) {
        return true;
      }
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes("Please retry your operation") ||
    msg.includes("catalog changes") ||
    msg.includes("does not match any in-progress transactions") ||
    msg.includes("WriteConflict") ||
    msg.includes("Unable to acquire IX lock")
  );
}
