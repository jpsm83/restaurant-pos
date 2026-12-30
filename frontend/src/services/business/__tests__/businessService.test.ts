/**
 * Unit tests for `businessService.ts` — venue profile updates over the shared `http`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IDEMPOTENCY_KEY_PATTERN } from "@/test/idempotencyTestUtils";
import { updateBusinessProfile } from "../businessService";

const { mockPatch } = vi.hoisted(() => ({
  mockPatch: vi.fn(),
}));

vi.mock("../../http", () => ({
  http: {
    patch: (...args: unknown[]) => mockPatch(...args),
  },
}));

function minimalFormData() {
  const fd = new FormData();
  fd.append("tradeName", "Café Demo");
  fd.append("email", "owner@demo.test");
  fd.append("phoneNumber", "+1000000000");
  fd.append("currencyTrade", "USD");
  fd.append(
    "address",
    JSON.stringify({
      country: "CH",
      state: "VD",
      city: "Lausanne",
      street: "Rue Test",
      buildingNumber: "1",
      postCode: "1000",
    }),
  );
  return fd;
}

describe("updateBusinessProfile", () => {
  beforeEach(() => {
    mockPatch.mockReset();
  });

  it("PATCHes profile with a UUID Idempotency-Key", async () => {
    mockPatch.mockResolvedValue({
      data: { message: "Business updated" },
    });

    const fd = minimalFormData();
    const result = await updateBusinessProfile(
      "507f1f77bcf86cd799439011",
      fd,
    );

    expect(mockPatch).toHaveBeenCalledTimes(1);
    const [url, body, config] = mockPatch.mock.calls[0] as [
      string,
      FormData,
      { headers?: Record<string, string> },
    ];
    expect(url).toBe("/api/v1/business/507f1f77bcf86cd799439011");
    expect(body).toBe(fd);
    expect(config.headers?.["Idempotency-Key"]).toMatch(
      IDEMPOTENCY_KEY_PATTERN,
    );
    expect(config.headers?.["X-Idempotency-Key"]).toBeUndefined();
    expect(config.headers?.["X-Correlation-Id"]).toBe(
      config.headers?.["Idempotency-Key"],
    );

    expect(result).toEqual({ message: "Business updated" });
  });

  it("reuses one Idempotency-Key across retries and rotates for a corrected profile payload", async () => {
    const businessId = "507f1f77bcf86cd799439022";
    const firstForm = minimalFormData();
    const correctedForm = minimalFormData();
    correctedForm.set("tradeName", "Café Corrected");
    mockPatch
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: { message: "Business updated" } })
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: { message: "Business updated" } })
      .mockResolvedValueOnce({ data: { message: "Business updated" } });

    await expect(
      updateBusinessProfile(businessId, firstForm),
    ).rejects.toMatchObject({ code: "businessUpdate.transport" });
    await expect(
      updateBusinessProfile(businessId, firstForm),
    ).resolves.toEqual({ message: "Business updated" });
    await expect(
      updateBusinessProfile(businessId, correctedForm),
    ).rejects.toMatchObject({ code: "businessUpdate.transport" });
    await expect(
      updateBusinessProfile(businessId, correctedForm),
    ).resolves.toEqual({ message: "Business updated" });
    await expect(
      updateBusinessProfile(businessId, correctedForm),
    ).resolves.toEqual({ message: "Business updated" });

    const keys = mockPatch.mock.calls.map(
      (call) =>
        (call[2] as { headers?: Record<string, string> } | undefined)?.headers?.[
          "Idempotency-Key"
        ],
    );
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(keys[3]).toBe(keys[2]);
    expect(keys[4]).toEqual(expect.any(String));
    expect(keys[4]).not.toBe(keys[2]);
  });

  it("reuses the key when the same FormData fields are appended in a different order", async () => {
    const businessId = "507f1f77bcf86cd799439033";
    const firstForm = new FormData();
    firstForm.append("tradeName", "Café Order");
    firstForm.append("phoneNumber", "1234567890");
    const reorderedForm = new FormData();
    reorderedForm.append("phoneNumber", "1234567890");
    reorderedForm.append("tradeName", "Café Order");
    mockPatch
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: { message: "Business updated" } });

    await expect(
      updateBusinessProfile(businessId, firstForm),
    ).rejects.toMatchObject({ code: "businessUpdate.transport" });
    await expect(
      updateBusinessProfile(businessId, reorderedForm),
    ).resolves.toEqual({ message: "Business updated" });

    const keys = mockPatch.mock.calls.map(
      (call) =>
        (call[2] as { headers?: Record<string, string> } | undefined)?.headers?.[
          "Idempotency-Key"
        ],
    );
    expect(keys[1]).toBe(keys[0]);
  });

  it("rotates the key when a different File replaces the image with the same metadata", async () => {
    const businessId = "507f1f77bcf86cd799439044";
    const firstForm = new FormData();
    firstForm.append(
      "imageUrl",
      new File(["first"], "logo.png", {
        type: "image/png",
        lastModified: 1,
      }),
    );
    const secondForm = new FormData();
    secondForm.append(
      "imageUrl",
      new File(["second"], "logo.png", {
        type: "image/png",
        lastModified: 1,
      }),
    );
    mockPatch
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: { message: "Business updated" } });

    await expect(
      updateBusinessProfile(businessId, firstForm),
    ).rejects.toMatchObject({ code: "businessUpdate.transport" });
    await expect(
      updateBusinessProfile(businessId, secondForm),
    ).resolves.toEqual({ message: "Business updated" });

    const keys = mockPatch.mock.calls.map(
      (call) =>
        (call[2] as { headers?: Record<string, string> } | undefined)?.headers?.[
          "Idempotency-Key"
        ],
    );
    expect(keys[1]).not.toBe(keys[0]);
  });

  it("does not coalesce concurrent profile updates with different payloads", async () => {
    type MockAxiosPatchResult = { data: { message: string } };
    const deferred: Array<(value: MockAxiosPatchResult) => void> = [];
    mockPatch.mockImplementation(
      () =>
        new Promise<MockAxiosPatchResult>((resolve) => {
          deferred.push(resolve);
        }),
    );

    const businessId = "507f1f77bcf86cd799439055";
    const firstForm = minimalFormData();
    const secondForm = minimalFormData();
    secondForm.set("tradeName", "Café Different");
    const first = updateBusinessProfile(businessId, firstForm);
    const second = updateBusinessProfile(businessId, secondForm);

    expect(first).not.toBe(second);
    expect(mockPatch).toHaveBeenCalledTimes(2);

    deferred[0]?.({ data: { message: "Business updated" } });
    deferred[1]?.({ data: { message: "Business updated" } });
    await expect(first).resolves.toEqual({ message: "Business updated" });
    await expect(second).resolves.toEqual({ message: "Business updated" });
  });

  it("coalesces concurrent profile updates for the same business", async () => {
    type MockAxiosPatchResult = {
      data: {
        message: string;
      };
    };
    const deferred: {
      resolve?: (value: MockAxiosPatchResult) => void;
    } = {};
    const pending = new Promise<MockAxiosPatchResult>((resolve) => {
      deferred.resolve = resolve;
    });
    mockPatch.mockReturnValue(pending);

    const fd1 = minimalFormData();
    const fd2 = minimalFormData();
    const p1 = updateBusinessProfile("507f1f77bcf86cd799439011", fd1);
    const p2 = updateBusinessProfile("507f1f77bcf86cd799439011", fd2);

    expect(mockPatch).toHaveBeenCalledTimes(1);

    deferred.resolve?.({
      data: {
        message: "Business updated",
      },
    });

    await expect(Promise.all([p1, p2])).resolves.toEqual([
      { message: "Business updated" },
      { message: "Business updated" },
    ]);
  });
});
