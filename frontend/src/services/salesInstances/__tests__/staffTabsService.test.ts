/**
 * Staff-tabs service tests — a transfer retried with reordered or duplicated
 * selection IDs reuses one Idempotency-Key and sends the same canonical body,
 * while a changed selection is a new act with a new key.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TransferOrdersBody } from "restaurant-pos-packages/schemas/salesInstances";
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

const drafts = (orderIds: string[]): TransferOrdersBody => ({
  sourceSalesInstanceId: "si2",
  mode: "drafts",
  orderIds,
});

const batches = (batchIds: string[]): TransferOrdersBody => ({
  sourceSalesInstanceId: "si2",
  mode: "batches",
  batchIds,
});

function transfer(body: TransferOrdersBody) {
  return transferOrders("si1", body);
}

function requestKeys() {
  return mockPost.mock.calls.map((call) => callHeader(call, 2));
}

function requestBodies() {
  return mockPost.mock.calls.map((call) => call[1]);
}

describe("transferOrders keyed writes", () => {
  beforeEach(() => {
    mockPost.mockReset();
  });

  it.each([
    {
      label: "order IDs",
      build: drafts,
      first: ["o-b", "o-a"],
      retry: ["o-a", "o-b"],
      canonical: ["o-a", "o-b"],
    },
    {
      label: "batch IDs",
      build: batches,
      first: ["b-2", "b-1", "b-2"],
      retry: ["b-1", "b-2"],
      canonical: ["b-1", "b-2"],
    },
  ])(
    "reuses one key and sends the canonical body when a retry reorders $label",
    async ({ build, first, retry, canonical }) => {
      mockPost
        .mockRejectedValueOnce(new Error("network down"))
        .mockResolvedValueOnce({ data: transferResult });

      await expect(transfer(build(first))).rejects.toMatchObject({
        code: "transferOrders.transport",
      });
      await expect(transfer(build(retry))).resolves.toEqual(transferResult);

      const keys = requestKeys();
      expect(keys[0]).toEqual(expect.any(String));
      expect(keys[1]).toBe(keys[0]);
      expect(requestBodies()).toEqual([
        build(canonical),
        build(canonical),
      ]);
    },
  );

  it("mints a new key for a different set of order IDs and reuses it on retry", async () => {
    mockPost
      .mockRejectedValueOnce(new Error("network down"))
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: transferResult });

    await expect(transfer(drafts(["o-a", "o-b"]))).rejects.toMatchObject({
      code: "transferOrders.transport",
    });
    await expect(transfer(drafts(["o-a", "o-c"]))).rejects.toMatchObject({
      code: "transferOrders.transport",
    });
    await expect(transfer(drafts(["o-c", "o-a"]))).resolves.toEqual(
      transferResult,
    );

    const keys = requestKeys();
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
      transfer({
        sourceSalesInstanceId: "si2",
        mode: "fullContents",
        orderIds: [],
      }),
    ).rejects.toMatchObject({ code: "transferOrders.transport" });
    await expect(
      transfer({ sourceSalesInstanceId: "si2", mode: "fullContents" }),
    ).resolves.toEqual(transferResult);

    const keys = requestKeys();
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
    expect(requestBodies()).toEqual([
      { sourceSalesInstanceId: "si2", mode: "fullContents" },
      { sourceSalesInstanceId: "si2", mode: "fullContents" },
    ]);
  });
});
