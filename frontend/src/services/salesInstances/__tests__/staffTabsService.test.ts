/**
 * Staff-tabs service tests — a transfer retried with reordered order IDs
 * reuses one Idempotency-Key and sends the same canonical body, while a
 * changed selection is a new act with a new key.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callHeader } from "../../../test/idempotencyTestUtils";

const { mockPost } = vi.hoisted(() => ({
  mockPost: vi.fn(),
}));

vi.mock("../../http", () => ({
  http: {
    post: (...args: unknown[]) => mockPost(...args),
  },
}));

import { transferOrders } from "../staffTabsService";

const transferResult = {
  sourceSalesInstanceId: "si2",
  destinationSalesInstanceId: "si1",
  movedOrderCount: 2,
  movedBatchCount: 0,
  skippedPaidDraftCount: 0,
  skippedPaidBatchCount: 0,
};

describe("transferOrders keyed writes", () => {
  beforeEach(() => {
    mockPost.mockReset();
  });

  it("reuses one key and sends the canonical body when a retry reorders order IDs", async () => {
    mockPost
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: transferResult });

    await expect(
      transferOrders("si1", {
        sourceSalesInstanceId: "si2",
        mode: "drafts",
        orderIds: ["o-b", "o-a"],
      }),
    ).rejects.toMatchObject({ code: "transferOrders.transport" });
    await expect(
      transferOrders("si1", {
        sourceSalesInstanceId: "si2",
        mode: "drafts",
        orderIds: ["o-a", "o-b"],
      }),
    ).resolves.toEqual(transferResult);

    const keys = mockPost.mock.calls.map((call) => callHeader(call, 2));
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
    expect(mockPost.mock.calls.map((call) => call[1])).toEqual([
      {
        sourceSalesInstanceId: "si2",
        mode: "drafts",
        orderIds: ["o-a", "o-b"],
      },
      {
        sourceSalesInstanceId: "si2",
        mode: "drafts",
        orderIds: ["o-a", "o-b"],
      },
    ]);
  });

  it("mints a new key for a different set of order IDs and reuses it on retry", async () => {
    mockPost
      .mockRejectedValueOnce(new Error("network down"))
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: transferResult });

    await expect(
      transferOrders("si1", {
        sourceSalesInstanceId: "si2",
        mode: "drafts",
        orderIds: ["o-a", "o-b"],
      }),
    ).rejects.toMatchObject({ code: "transferOrders.transport" });
    await expect(
      transferOrders("si1", {
        sourceSalesInstanceId: "si2",
        mode: "drafts",
        orderIds: ["o-a", "o-c"],
      }),
    ).rejects.toMatchObject({ code: "transferOrders.transport" });
    await expect(
      transferOrders("si1", {
        sourceSalesInstanceId: "si2",
        mode: "drafts",
        orderIds: ["o-c", "o-a"],
      }),
    ).resolves.toEqual(transferResult);

    const keys = mockPost.mock.calls.map((call) => callHeader(call, 2));
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toEqual(expect.any(String));
    expect(keys[1]).not.toBe(keys[0]);
    expect(keys[2]).toBe(keys[1]);
  });

  it("treats an empty selection array as the same full-contents act", async () => {
    mockPost
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: transferResult });

    await expect(
      transferOrders("si1", {
        sourceSalesInstanceId: "si2",
        mode: "fullContents",
        orderIds: [],
      }),
    ).rejects.toMatchObject({ code: "transferOrders.transport" });
    await expect(
      transferOrders("si1", {
        sourceSalesInstanceId: "si2",
        mode: "fullContents",
      }),
    ).resolves.toEqual(transferResult);

    const keys = mockPost.mock.calls.map((call) => callHeader(call, 2));
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
    expect(mockPost.mock.calls.map((call) => call[1])).toEqual([
      { sourceSalesInstanceId: "si2", mode: "fullContents" },
      { sourceSalesInstanceId: "si2", mode: "fullContents" },
    ]);
  });
});
