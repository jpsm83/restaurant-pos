import { describe, expect, it, vi } from "vitest";
import { attemptPayloadSignature, runKeyedAttempt } from "../idempotencyKey";

function completedFailure(status: number, type: string) {
  return {
    isAxiosError: true,
    message: "server answered",
    response: {
      status,
      data: { type, title: "Failed", status, detail: "Failed" },
    },
  };
}

describe("attemptPayloadSignature", () => {
  it("canonicalizes object key order deeply while preserving array order", () => {
    const first = {
      b: 1,
      a: { d: 2, c: [{ y: 1, x: 2 }] },
      items: ["one", "two"],
    };
    const reordered = {
      items: ["one", "two"],
      a: { c: [{ x: 2, y: 1 }], d: 2 },
      b: 1,
    };
    expect(attemptPayloadSignature(first)).toBe(
      attemptPayloadSignature(reordered),
    );
    expect(attemptPayloadSignature(first)).not.toBe(
      attemptPayloadSignature({ ...first, items: ["two", "one"] }),
    );
  });
});

describe("runKeyedAttempt", () => {
  it("shares one request and one key across concurrent calls for the same act", async () => {
    const keys: string[] = [];
    let release: (value: string) => void = () => {};
    const run = vi.fn((headers: Record<string, string>) => {
      keys.push(headers["Idempotency-Key"] ?? "");
      return new Promise<string>((resolve) => {
        release = resolve;
      });
    });

    const first = runKeyedAttempt("act-concurrent", "billRequest", run);
    const second = runKeyedAttempt("act-concurrent", "billRequest", run);

    expect(run).toHaveBeenCalledTimes(1);
    release("ok");
    await expect(Promise.all([first, second])).resolves.toEqual(["ok", "ok"]);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toBeTruthy();
  });

  it("rejects every concurrent caller with the shared failure and reuses the key on retry", async () => {
    const keys: string[] = [];
    const pending: Array<{
      resolve: (value: string) => void;
      reject: (reason?: unknown) => void;
    }> = [];
    const run = vi.fn((headers: Record<string, string>) => {
      keys.push(headers["Idempotency-Key"] ?? "");
      return new Promise<string>((resolve, reject) => {
        pending.push({ resolve, reject });
      });
    });

    const first = runKeyedAttempt("act-concurrent-failure", "billRequest", run);
    const second = runKeyedAttempt(
      "act-concurrent-failure",
      "billRequest",
      run,
    );

    expect(run).toHaveBeenCalledTimes(1);
    pending[0]?.reject(new Error("network down"));
    await expect(first).rejects.toMatchObject({ code: "billRequest.transport" });
    await expect(second).rejects.toMatchObject({
      code: "billRequest.transport",
    });
    expect(keys).toHaveLength(1);

    const retry = runKeyedAttempt("act-concurrent-failure", "billRequest", run);
    expect(run).toHaveBeenCalledTimes(2);
    pending[1]?.resolve("ok");
    await expect(retry).resolves.toBe("ok");
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it("keeps the key available until every attached caller settles", async () => {
    const keys: string[] = [];
    const resolvers: Array<(value: string) => void> = [];
    const run = vi.fn((headers: Record<string, string>) => {
      keys.push(headers["Idempotency-Key"] ?? "");
      return new Promise<string>((resolve) => {
        resolvers.push(resolve);
      });
    });

    const first = runKeyedAttempt("act-settle-window", "billRequest", run);
    const second = runKeyedAttempt("act-settle-window", "billRequest", run);
    resolvers[0]?.("first");
    let followUp: Promise<string> | undefined;
    queueMicrotask(() => {
      followUp = runKeyedAttempt("act-settle-window", "billRequest", run);
    });

    await expect(Promise.all([first, second])).resolves.toEqual([
      "first",
      "first",
    ]);
    expect(followUp).toBeDefined();
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);

    resolvers[1]?.("second");
    await expect(followUp).resolves.toBe("second");

    const third = runKeyedAttempt("act-settle-window", "billRequest", run);
    expect(keys).toHaveLength(3);
    expect(keys[2]).not.toBe(keys[0]);
    resolvers[2]?.("third");
    await expect(third).resolves.toBe("third");
  });

  it("coalesces a double-tap and starts a new key after the outcome settles", async () => {
    const keys: string[] = [];
    let release: (value: string) => void = () => {};
    let calls = 0;
    const run = vi.fn((headers: Record<string, string>) => {
      keys.push(headers["Idempotency-Key"] ?? "");
      calls += 1;
      if (calls === 1) {
        return new Promise<string>((resolve) => {
          release = resolve;
        });
      }
      return Promise.resolve("second");
    });

    const tap1 = runKeyedAttempt("act-double-tap", "billRequest", run);
    const tap2 = runKeyedAttempt("act-double-tap", "billRequest", run);

    expect(run).toHaveBeenCalledTimes(1);
    release("first");
    await expect(Promise.all([tap1, tap2])).resolves.toEqual([
      "first",
      "first",
    ]);
    await expect(
      runKeyedAttempt("act-double-tap", "billRequest", run),
    ).resolves.toBe("second");
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it("keeps each act's key across interleaved retries and mints a new key after completion", async () => {
    const keys: string[] = [];
    const fail = async (headers: Record<string, string>) => {
      keys.push(headers["Idempotency-Key"] ?? "");
      throw new Error("network down");
    };
    const succeed = async (headers: Record<string, string>) => {
      keys.push(headers["Idempotency-Key"] ?? "");
      return "ok";
    };

    await expect(runKeyedAttempt("act-a", "billRequest", fail)).rejects.toThrow();
    await expect(runKeyedAttempt("act-b", "billRequest", succeed)).resolves.toBe("ok");
    await expect(runKeyedAttempt("act-a", "billRequest", succeed)).resolves.toBe("ok");
    await expect(runKeyedAttempt("act-a", "billRequest", succeed)).resolves.toBe("ok");

    expect(keys[0]).toBeTruthy();
    expect(keys[2]).toBe(keys[0]);
    expect(keys[1]).not.toBe(keys[0]);
    expect(keys[3]).not.toBe(keys[0]);
  });

  it("keeps the key after an ambiguous internal server problem and rotates after success", async () => {
    const keys: string[] = [];
    const record = async (headers: Record<string, string>) => {
      keys.push(headers["Idempotency-Key"] ?? "");
    };

    await expect(
      runKeyedAttempt("act-server-failure", "billRequest", async (headers) => {
        await record(headers);
        throw completedFailure(
          500,
          "https://restaurant-pos.app/errors/internal",
        );
      }),
    ).rejects.toThrow();
    await expect(
      runKeyedAttempt("act-server-failure", "billRequest", record),
    ).resolves.toBeUndefined();
    await expect(
      runKeyedAttempt("act-server-failure", "billRequest", record),
    ).resolves.toBeUndefined();
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("releases the key on a completed failure and keeps it on an in-flight conflict", async () => {
    const keys: string[] = [];
    const record = async (headers: Record<string, string>) => {
      keys.push(headers["Idempotency-Key"] ?? "");
    };

    await expect(
      runKeyedAttempt("act-completed", "billRequest", async (headers) => {
        await record(headers);
        throw completedFailure(400, "https://restaurant-pos.app/errors/validation");
      }),
    ).rejects.toThrow();
    await expect(
      runKeyedAttempt("act-completed", "billRequest", record),
    ).resolves.toBeUndefined();
    expect(keys[1]).not.toBe(keys[0]);

    await expect(
      runKeyedAttempt("act-in-flight", "billRequest", async (headers) => {
        await record(headers);
        throw completedFailure(
          409,
          "https://restaurant-pos.app/errors/idempotency-in-progress",
        );
      }),
    ).rejects.toThrow();
    await expect(
      runKeyedAttempt("act-in-flight", "billRequest", record),
    ).resolves.toBeUndefined();
    expect(keys[3]).toBe(keys[2]);
  });
});
