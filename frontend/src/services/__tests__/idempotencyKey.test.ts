import { describe, expect, it } from "vitest";
import { runKeyedAttempt } from "../idempotencyKey";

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

describe("runKeyedAttempt", () => {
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

  it("releases the key after a completed internal server problem", async () => {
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
    expect(keys[1]).not.toBe(keys[0]);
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
