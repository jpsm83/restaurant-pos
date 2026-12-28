import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSalesPoint,
  deleteSalesPoint,
  reactivateSalesPoint,
  reissueSalesPointQr,
} from "../salesPointsService";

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

const pointInput = {
  salesPointName: "Table 1",
  salesPointType: "table" as const,
  selfOrdering: false,
};
const pointView = {
  id: "sp1",
  ...pointInput,
  qrCode: "a".repeat(64),
  businessId: "b-sp",
  deleted: false,
};

function headerKey(call: unknown[], configIndex: number): unknown {
  return (
    call[configIndex] as { headers?: Record<string, unknown> } | undefined
  )?.headers?.["Idempotency-Key"];
}

describe("salesPointsService keyed writes", () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockDelete.mockReset();
    mockPatch.mockReset();
  });

  it("reuses the create key across a retry and rotates for a corrected payload", async () => {
    mockPost
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: pointView })
      .mockResolvedValueOnce({ data: { ...pointView, id: "sp2" } });

    await expect(
      createSalesPoint("b-sp", { ...pointInput, selfOrdering: undefined }),
    ).rejects.toMatchObject({ code: "salesPointsCreate.transport" });
    await expect(createSalesPoint("b-sp", pointInput)).resolves.toEqual(
      pointView,
    );
    await expect(
      createSalesPoint("b-sp", { ...pointInput, salesPointName: "Table 2" }),
    ).resolves.toEqual({ ...pointView, id: "sp2" });

    const keys = mockPost.mock.calls.map((call) => headerKey(call, 2));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("reuses the reissue key across a retry and rotates after success", async () => {
    const reissued = { ...pointView, qrCode: "b".repeat(64) };
    mockPost
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: reissued })
      .mockResolvedValueOnce({ data: reissued });

    await expect(
      reissueSalesPointQr("b-sp-qr", "sp1"),
    ).rejects.toMatchObject({ code: "salesPointsReissueQr.transport" });
    await expect(reissueSalesPointQr("b-sp-qr", "sp1")).resolves.toEqual(
      reissued,
    );
    await expect(reissueSalesPointQr("b-sp-qr", "sp1")).resolves.toEqual(
      reissued,
    );

    const keys = mockPost.mock.calls.map((call) => headerKey(call, 2));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(mockPost).toHaveBeenNthCalledWith(
      1,
      "/api/v1/business/b-sp-qr/sales-points/sp1/reissue-qr",
      undefined,
      { headers: { "Idempotency-Key": keys[0] } },
    );
  });

  it("reuses delete and reactivate keys across retries", async () => {
    mockDelete
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: undefined });
    mockPost
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: pointView });

    await expect(
      deleteSalesPoint("b-sp-del", "sp1"),
    ).rejects.toMatchObject({ code: "salesPointsDelete.transport" });
    await expect(deleteSalesPoint("b-sp-del", "sp1")).resolves.toBeUndefined();
    const deleteKeys = mockDelete.mock.calls.map((call) => headerKey(call, 1));
    expect(deleteKeys[1]).toBe(deleteKeys[0]);

    await expect(
      reactivateSalesPoint("b-sp-react", "sp1"),
    ).rejects.toMatchObject({ code: "salesPointsReactivate.transport" });
    await expect(reactivateSalesPoint("b-sp-react", "sp1")).resolves.toEqual(
      pointView,
    );
    const reactivateKeys = mockPost.mock.calls.map((call) => headerKey(call, 2));
    expect(reactivateKeys[1]).toBe(reactivateKeys[0]);
  });
});
