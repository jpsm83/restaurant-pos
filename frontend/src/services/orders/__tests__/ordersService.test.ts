/**
 * Orders service tests — keyed order writes reuse one Idempotency-Key per
 * intentional act across retries, and mint a new key after success or for a
 * corrected payload.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateDraftOrderBody } from "restaurant-pos-packages/schemas/orders";

const { mockPost, mockPatch, mockDelete } = vi.hoisted(() => ({
  mockPost: vi.fn(),
  mockPatch: vi.fn(),
  mockDelete: vi.fn(),
}));

vi.mock("../../http", () => ({
  http: {
    post: (...args: unknown[]) => mockPost(...args),
    patch: (...args: unknown[]) => mockPatch(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
  },
}));

import {
  applyManualDiscount,
  cancelSentOrder,
  createDraftOrder,
  inviteSentOrder,
  removeDraftOrder,
  voidSentOrder,
} from "../ordersService";

const draftInput: CreateDraftOrderBody = {
  businessGoodId: "g1",
  orderGrossPrice: 12,
  orderNetPrice: 12,
  orderCostPrice: 4,
  salesInstanceId: "si1",
  businessId: "b1",
  dailyReferenceNumber: 7,
};

function keyAt(call: unknown[], configIndex: number): unknown {
  return (
    call[configIndex] as { headers?: Record<string, unknown> } | undefined
  )?.headers?.["Idempotency-Key"];
}

describe("ordersService keyed writes", () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockPatch.mockReset();
    mockDelete.mockReset();
  });

  it("reuses the draft-create key across a retry and rotates after success", async () => {
    mockPost
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: { _id: "o-created" } })
      .mockResolvedValueOnce({ data: { _id: "o-second" } });

    await expect(createDraftOrder(draftInput)).rejects.toMatchObject({
      code: "draftOrderCreate.transport",
    });
    await expect(createDraftOrder(draftInput)).resolves.toEqual({
      _id: "o-created",
    });
    await expect(createDraftOrder(draftInput)).resolves.toEqual({
      _id: "o-second",
    });

    const keys = mockPost.mock.calls.map((call) => keyAt(call, 2));
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(mockPost).toHaveBeenNthCalledWith(1, "/api/v1/orders", draftInput, {
      headers: { "Idempotency-Key": keys[0] },
    });
  });

  it("mints a new draft-create key for a corrected payload, ignoring object key order", async () => {
    const changedInput = {
      ...draftInput,
      businessId: "b-corrected",
      comments: "fixed",
    };
    const reorderedInput = Object.fromEntries(
      Object.entries(changedInput).reverse(),
    ) as CreateDraftOrderBody;
    mockPost
      .mockRejectedValueOnce(new Error("network down"))
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: { _id: "o-corrected" } });

    await expect(
      createDraftOrder({ ...draftInput, businessId: "b-corrected" }),
    ).rejects.toMatchObject({ code: "draftOrderCreate.transport" });
    await expect(createDraftOrder(changedInput)).rejects.toMatchObject({
      code: "draftOrderCreate.transport",
    });
    await expect(createDraftOrder(reorderedInput)).resolves.toEqual({
      _id: "o-corrected",
    });

    const keys = mockPost.mock.calls.map((call) => keyAt(call, 2));
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toEqual(expect.any(String));
    expect(keys[1]).not.toBe(keys[0]);
    expect(keys[2]).toBe(keys[1]);
  });

  it("reuses the draft-remove key across a retry and rotates after success", async () => {
    mockDelete
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: undefined })
      .mockResolvedValueOnce({ data: undefined });

    await expect(removeDraftOrder("o-remove")).rejects.toMatchObject({
      code: "draftOrderRemove.transport",
    });
    await expect(removeDraftOrder("o-remove")).resolves.toBeUndefined();
    await expect(removeDraftOrder("o-remove")).resolves.toBeUndefined();

    const keys = mockDelete.mock.calls.map((call) => keyAt(call, 1));
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(mockDelete).toHaveBeenNthCalledWith(
      1,
      "/api/v1/orders/o-remove",
      { headers: { "Idempotency-Key": keys[0] } },
    );
  });

  it.each([
    {
      act: voidSentOrder,
      path: "void",
      operation: "orderVoid",
      orderId: "o-void",
    },
    {
      act: inviteSentOrder,
      path: "invitation",
      operation: "orderInvitation",
      orderId: "o-invite",
    },
  ])(
    "reuses the $path key across a retry and rotates for a corrected reason",
    async ({ act, path, operation, orderId }) => {
      const payload = { reasonCode: "wrongItem" };
      const corrected = { reasonCode: "outOfStock" };
      mockPatch
        .mockRejectedValueOnce(new Error("network down"))
        .mockRejectedValueOnce(new Error("network down"))
        .mockResolvedValueOnce({ data: { billingStatus: "Void" } });

      await expect(act(orderId, payload)).rejects.toMatchObject({
        code: `${operation}.transport`,
      });
      await expect(act(orderId, payload)).rejects.toMatchObject({
        code: `${operation}.transport`,
      });
      await expect(act(orderId, corrected)).resolves.toBeUndefined();

      const keys = mockPatch.mock.calls.map((call) => keyAt(call, 2));
      expect(keys[0]).toEqual(expect.any(String));
      expect(keys[1]).toBe(keys[0]);
      expect(keys[2]).not.toBe(keys[0]);
      expect(mockPatch).toHaveBeenNthCalledWith(
        1,
        `/api/v1/orders/${orderId}/${path}`,
        payload,
        { headers: { "Idempotency-Key": keys[0] } },
      );
    },
  );

  it("reuses the manual-discount key across a retry and rotates for a corrected discount", async () => {
    const payload = { discountPercentage: 25, reasonCode: "guestRecovery" };
    const corrected = {
      discountPercentage: 10,
      reasonCode: "serviceRecovery",
    };
    mockPatch
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: {} })
      .mockResolvedValueOnce({ data: {} });

    await expect(
      applyManualDiscount("o-discount", payload),
    ).rejects.toMatchObject({ code: "manualDiscount.transport" });
    await expect(
      applyManualDiscount("o-discount", payload),
    ).resolves.toBeUndefined();
    await expect(
      applyManualDiscount("o-discount", corrected),
    ).resolves.toBeUndefined();

    const keys = mockPatch.mock.calls.map((call) => keyAt(call, 2));
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(mockPatch).toHaveBeenNthCalledWith(
      1,
      "/api/v1/orders/o-discount/manual-discount",
      payload,
      { headers: { "Idempotency-Key": keys[0] } },
    );
  });

  it("reuses the cancel key across a retry and rotates for a different cancellation", async () => {
    mockDelete
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: undefined })
      .mockResolvedValueOnce({ data: undefined });

    await expect(cancelSentOrder("o-cancel")).rejects.toMatchObject({
      code: "sentOrderCancel.transport",
    });
    await expect(cancelSentOrder("o-cancel")).resolves.toBeUndefined();
    await expect(cancelSentOrder("o-cancel-new")).resolves.toBeUndefined();

    const keys = mockDelete.mock.calls.map((call) => keyAt(call, 1));
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(mockDelete).toHaveBeenNthCalledWith(
      1,
      "/api/v1/orders/o-cancel",
      { headers: { "Idempotency-Key": keys[0] } },
    );
  });
});
