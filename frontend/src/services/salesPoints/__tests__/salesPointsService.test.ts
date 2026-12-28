import { beforeEach, describe, expect, it, vi } from "vitest";
import { callHeader } from "../../../test/idempotencyTestUtils";
import {
  createSalesPoint,
  deleteSalesPoint,
  reactivateSalesPoint,
  reissueSalesPointQr,
  updateSalesPoint,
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

describe("salesPointsService keyed writes", () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockDelete.mockReset();
    mockPatch.mockReset();
  });

  it("reuses the create key across equivalent retries and rotates for a corrected payload or after success", async () => {
    mockPost
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: pointView })
      .mockResolvedValueOnce({ data: { ...pointView, id: "sp2" } })
      .mockResolvedValueOnce({ data: { ...pointView, id: "sp3" } });

    await expect(
      createSalesPoint("b-sp", {
        ...pointInput,
        salesPointName: " Table  1 ",
        selfOrdering: undefined,
      }),
    ).rejects.toMatchObject({ code: "salesPointsCreate.transport" });
    await expect(createSalesPoint("b-sp", pointInput)).resolves.toEqual(
      pointView,
    );
    await expect(createSalesPoint("b-sp", pointInput)).resolves.toEqual({
      ...pointView,
      id: "sp2",
    });
    await expect(
      createSalesPoint("b-sp", { ...pointInput, salesPointName: "Table 2" }),
    ).resolves.toEqual({ ...pointView, id: "sp3" });

    const keys = mockPost.mock.calls.map((call) => callHeader(call, 2));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(keys[3]).not.toBe(keys[2]);
    expect(mockPost).toHaveBeenNthCalledWith(
      2,
      "/api/v1/business/b-sp/sales-points",
      pointInput,
      { headers: { "Idempotency-Key": keys[0] } },
    );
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

    const keys = mockPost.mock.calls.map((call) => callHeader(call, 2));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(mockPost).toHaveBeenNthCalledWith(
      1,
      "/api/v1/business/b-sp-qr/sales-points/sp1/reissue-qr",
      undefined,
      { headers: { "Idempotency-Key": keys[0] } },
    );
  });

  it("reuses delete and reactivate keys across retries and rotates after success", async () => {
    mockDelete
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: undefined })
      .mockResolvedValueOnce({ data: undefined });
    mockPost
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: pointView })
      .mockResolvedValueOnce({ data: pointView });

    await expect(
      deleteSalesPoint("b-sp-del", "sp1"),
    ).rejects.toMatchObject({ code: "salesPointsDelete.transport" });
    await expect(deleteSalesPoint("b-sp-del", "sp1")).resolves.toBeUndefined();
    await expect(deleteSalesPoint("b-sp-del", "sp1")).resolves.toBeUndefined();
    const deleteKeys = mockDelete.mock.calls.map((call) => callHeader(call, 1));
    expect(deleteKeys[1]).toBe(deleteKeys[0]);
    expect(deleteKeys[2]).not.toBe(deleteKeys[0]);
    expect(mockDelete).toHaveBeenNthCalledWith(
      1,
      "/api/v1/business/b-sp-del/sales-points/sp1",
      { headers: { "Idempotency-Key": deleteKeys[0] } },
    );

    await expect(
      reactivateSalesPoint("b-sp-react", "sp1"),
    ).rejects.toMatchObject({ code: "salesPointsReactivate.transport" });
    await expect(reactivateSalesPoint("b-sp-react", "sp1")).resolves.toEqual(
      pointView,
    );
    await expect(reactivateSalesPoint("b-sp-react", "sp1")).resolves.toEqual(
      pointView,
    );
    const reactivateKeys = mockPost.mock.calls.map((call) => callHeader(call, 2));
    expect(reactivateKeys[1]).toBe(reactivateKeys[0]);
    expect(reactivateKeys[2]).not.toBe(reactivateKeys[0]);
    expect(mockPost).toHaveBeenNthCalledWith(
      1,
      "/api/v1/business/b-sp-react/sales-points/sp1/reactivate",
      undefined,
      { headers: { "Idempotency-Key": reactivateKeys[0] } },
    );
  });

  it("keeps field edits natural without a key", async () => {
    mockPatch.mockResolvedValue({ data: pointView });

    await updateSalesPoint("b-sp-natural", "sp1", pointInput);

    expect(mockPatch).toHaveBeenCalledWith(
      "/api/v1/business/b-sp-natural/sales-points/sp1",
      pointInput,
    );
    expect(mockPatch.mock.calls[0]).toHaveLength(2);
  });
});
