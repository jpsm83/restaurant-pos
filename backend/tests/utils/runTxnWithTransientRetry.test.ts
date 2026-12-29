import mongoose from "mongoose";
import { MongoServerError } from "mongodb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runTxnWithTransientRetry } from "../../src/mongo/runTxnWithTransientRetry.ts";

function unknownCommitError(): MongoServerError {
  const error = new MongoServerError({ message: "commit result unknown" });
  error.addErrorLabel("UnknownTransactionCommitResult");
  return error;
}

describe("runTxnWithTransientRetry", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("retries an ambiguous commit on the same session without re-running the work", async () => {
    let calls = 0;
    let commits = 0;
    const session = {
      startTransaction: vi.fn(),
      commitTransaction: vi.fn(async () => {
        commits += 1;
        if (commits === 1) throw unknownCommitError();
      }),
      abortTransaction: vi.fn(async () => {}),
      endSession: vi.fn(),
    };
    vi.spyOn(mongoose, "startSession").mockResolvedValue(session as never);

    const outcome = await runTxnWithTransientRetry(async () => {
      calls += 1;
      return { type: "commit" as const, value: { ok: true } };
    });

    expect(outcome).toEqual({ type: "commit", value: { ok: true } });
    expect(calls).toBe(1);
    expect(commits).toBe(2);
    expect(session.abortTransaction).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it("retries the transaction callback after a definite transient commit error", async () => {
    let calls = 0;
    let commits = 0;
    const sessions: Array<{
      abortTransaction: ReturnType<typeof vi.fn>;
      endSession: ReturnType<typeof vi.fn>;
    }> = [];
    vi.spyOn(mongoose, "startSession").mockImplementation(async () => {
      const session = {
        startTransaction: vi.fn(),
        commitTransaction: vi.fn(async () => {
          commits += 1;
          if (commits === 1) {
            const error = new MongoServerError({ message: "WriteConflict" });
            error.addErrorLabel("TransientTransactionError");
            throw error;
          }
        }),
        abortTransaction: vi.fn(async () => {}),
        endSession: vi.fn(),
      };
      sessions.push(session);
      return session as never;
    });

    const outcome = await runTxnWithTransientRetry(async () => {
      calls += 1;
      return { type: "commit" as const, value: calls };
    });

    expect(outcome).toEqual({ type: "commit", value: 2 });
    expect(calls).toBe(2);
    expect(commits).toBe(2);
    expect(sessions).toHaveLength(2);
    expect(sessions[0].abortTransaction).toHaveBeenCalledTimes(1);
    expect(sessions[1].endSession).toHaveBeenCalledTimes(1);
  });

  it("does not replay the work when an ambiguous commit is followed by another error", async () => {
    let calls = 0;
    let commits = 0;
    const session = {
      startTransaction: vi.fn(),
      commitTransaction: vi.fn(async () => {
        commits += 1;
        if (commits === 1) throw unknownCommitError();
        const error = new MongoServerError({ message: "WriteConflict" });
        error.addErrorLabel("TransientTransactionError");
        throw error;
      }),
      abortTransaction: vi.fn(async () => {}),
      endSession: vi.fn(),
    };
    vi.spyOn(mongoose, "startSession").mockResolvedValue(session as never);

    await expect(
      runTxnWithTransientRetry(async () => {
        calls += 1;
        return { type: "commit" as const, value: 1 };
      }),
    ).rejects.toThrow("WriteConflict");

    expect(calls).toBe(1);
    expect(commits).toBe(2);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it("does not replay the work after an unresolved ambiguous commit", async () => {
    let calls = 0;
    let commits = 0;
    const session = {
      startTransaction: vi.fn(),
      commitTransaction: vi.fn(async () => {
        commits += 1;
        throw unknownCommitError();
      }),
      abortTransaction: vi.fn(async () => {}),
      endSession: vi.fn(),
    };
    vi.spyOn(mongoose, "startSession").mockResolvedValue(session as never);

    await expect(
      runTxnWithTransientRetry(async () => {
        calls += 1;
        return { type: "commit" as const, value: 1 };
      }),
    ).rejects.toThrow("commit result unknown");

    expect(calls).toBe(1);
    expect(commits).toBe(4);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });
});
