import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createBusinessGood,
  deleteBusinessGood,
  reactivateBusinessGood,
} from "../goodsService";

const { mockPost, mockDelete, mockPatch } = vi.hoisted(() => ({
  mockPost: vi.fn(),
  mockDelete: vi.fn(),
  mockPatch: vi.fn(),
}));

vi.mock("../../http", () => ({
  http: {
    post: (...args: unknown[]) => mockPost(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
    patch: (...args: unknown[]) => mockPatch(...args),
  },
}));

const goodInput = {
  name: "Cheese Burger",
  keyword: "burger",
  mainCategory: "Food" as const,
  subcategoryId: "n1",
  taxCategory: "Food" as const,
  sellingPrice: 12.99,
  preparationTime: 8,
  onMenu: true,
  addOn: false,
  choiceGroupIds: [],
};

const goodView = { id: "g1", ...goodInput };

function headerKey(call: unknown[], configIndex: number): unknown {
  return (
    call[configIndex] as { headers?: Record<string, unknown> } | undefined
  )?.headers?.["Idempotency-Key"];
}

describe("goodsService keyed writes", () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockDelete.mockReset();
    mockPatch.mockReset();
  });

  it("reuses the create key across a retry and rotates for a corrected payload or after success", async () => {
    mockPost
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: goodView })
      .mockResolvedValueOnce({ data: goodView })
      .mockResolvedValueOnce({ data: { ...goodView, id: "g2" } });

    await expect(
      createBusinessGood("b-goods-create", goodInput),
    ).rejects.toMatchObject({ code: "goodsCreate.transport" });
    await expect(
      createBusinessGood("b-goods-create", goodInput),
    ).resolves.toEqual(goodView);
    await expect(
      createBusinessGood("b-goods-create", goodInput),
    ).resolves.toEqual(goodView);
    await expect(
      createBusinessGood("b-goods-create", {
        ...goodInput,
        name: "Bacon Burger",
      }),
    ).resolves.toEqual({ ...goodView, id: "g2" });

    const keys = mockPost.mock.calls.map((call) => headerKey(call, 2));
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(keys[3]).not.toBe(keys[2]);
    expect(mockPost).toHaveBeenNthCalledWith(1, "/api/v1/business/b-goods-create/goods", goodInput, {
      headers: { "Idempotency-Key": keys[0] },
    });
  });

  it("reuses delete and reactivate keys across retries", async () => {
    mockDelete
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: undefined })
      .mockResolvedValueOnce({ data: undefined });
    mockPost
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: goodView })
      .mockResolvedValueOnce({ data: goodView });

    await expect(deleteBusinessGood("b-goods-del", "g1")).rejects.toMatchObject({
      code: "goodsDelete.transport",
    });
    await expect(deleteBusinessGood("b-goods-del", "g1")).resolves.toBeUndefined();
    await expect(deleteBusinessGood("b-goods-del", "g1")).resolves.toBeUndefined();
    const deleteKeys = mockDelete.mock.calls.map((call) => headerKey(call, 1));
    expect(deleteKeys[1]).toBe(deleteKeys[0]);
    expect(deleteKeys[2]).not.toBe(deleteKeys[0]);

    await expect(
      reactivateBusinessGood("b-goods-react", "g1"),
    ).rejects.toMatchObject({ code: "goodsReactivate.transport" });
    await expect(
      reactivateBusinessGood("b-goods-react", "g1"),
    ).resolves.toEqual(goodView);
    await expect(
      reactivateBusinessGood("b-goods-react", "g1"),
    ).resolves.toEqual(goodView);
    const reactivateCalls = mockPost.mock.calls;
    const reactivateKeys = reactivateCalls.map((call) => headerKey(call, 2));
    expect(reactivateKeys[1]).toBe(reactivateKeys[0]);
    expect(reactivateKeys[2]).not.toBe(reactivateKeys[0]);
    expect(mockPost).toHaveBeenLastCalledWith(
      "/api/v1/business/b-goods-react/goods/g1/reactivate",
      undefined,
      { headers: { "Idempotency-Key": reactivateKeys[2] } },
    );
  });
});
