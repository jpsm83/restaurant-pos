import mongoose, { type ClientSession } from "mongoose";
import {
  isTransientMongoClusterError,
  isUnknownTransactionCommitResult,
} from "./transientClusterError.ts";

const MAX_ATTEMPTS = 4;

export type TxnHttpAbort = {
  type: "http";
  status: number;
  body: Record<string, unknown>;
};

export type TxnCommit<T> = { type: "commit"; value: T };

export type TxnRunOutcome<T> = TxnHttpAbort | TxnCommit<T>;

type CommitAttemptResult =
  | { ok: true }
  | { ok: false; error: unknown; ambiguous: boolean };

async function commitTransactionWithRetry(
  session: ClientSession,
): Promise<CommitAttemptResult> {
  let ambiguous = false;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      await session.commitTransaction();
      return { ok: true };
    } catch (error) {
      if (!isUnknownTransactionCommitResult(error)) {
        return { ok: false, error, ambiguous };
      }
      ambiguous = true;
      if (attempt === MAX_ATTEMPTS - 1) {
        return { ok: false, error, ambiguous };
      }
      await new Promise((resolve) => setTimeout(resolve, 45 * (attempt + 1)));
    }
  }
  return { ok: false, error: new Error("Transaction commit failed"), ambiguous };
}

/**
 * Runs work in a transaction; retries only on transient MongoDB cluster errors.
 * Caller maps business exits to `{ type: "http", ... }` so those are not retried.
 */
export function runTxnWithTransientRetry<T>(
  run: (session: ClientSession) => Promise<TxnCommit<T>>,
): Promise<TxnCommit<T>>;
export function runTxnWithTransientRetry<T>(
  run: (session: ClientSession) => Promise<TxnRunOutcome<T>>,
): Promise<TxnRunOutcome<T>>;
export async function runTxnWithTransientRetry<T>(
  run: (session: ClientSession) => Promise<TxnRunOutcome<T>>,
): Promise<TxnRunOutcome<T>> {
  let last: unknown;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const session = await mongoose.startSession();
    let ambiguousCommit = false;
    try {
      session.startTransaction();
      const outcome = await run(session);
      if (outcome.type === "http") {
        await session.abortTransaction();
        return outcome;
      }
      const commit = await commitTransactionWithRetry(session);
      if (commit.ok) return outcome;
      ambiguousCommit = commit.ambiguous;
      throw commit.error;
    } catch (err) {
      await session.abortTransaction().catch(() => {});
      // Once a commit was ambiguous it may already have succeeded; replaying
      // the callback could duplicate its writes, so surface the failure.
      if (ambiguousCommit) throw err;
      if (isTransientMongoClusterError(err) && attempt < MAX_ATTEMPTS - 1) {
        last = err;
        await new Promise((r) => setTimeout(r, 45 * (attempt + 1)));
        continue;
      }
      throw err;
    } finally {
      session.endSession();
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}
