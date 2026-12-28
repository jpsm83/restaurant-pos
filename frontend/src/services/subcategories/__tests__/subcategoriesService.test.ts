import { AxiosError, type AxiosResponse } from "axios";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callHeader } from "../../../test/idempotencyTestUtils";
import {
  createSubcategory,
  deleteSubcategory,
  fetchSubcategoryTree,
  renameSubcategory,
} from "../subcategoriesService";

const { mockGet, mockPost, mockPatch, mockDelete } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockPost: vi.fn(),
  mockPatch: vi.fn(),
  mockDelete: vi.fn(),
}));

vi.mock("../../http", () => ({
  http: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    patch: (...args: unknown[]) => mockPatch(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
  },
}));

describe("subcategoriesService", () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
    mockPatch.mockReset();
    mockDelete.mockReset();
  });

  it("reads the venue tree", async () => {
    mockGet.mockResolvedValue({
      data: { categories: [] },
    });

    await expect(fetchSubcategoryTree("b1")).resolves.toEqual({
      categories: [],
    });
    expect(mockGet).toHaveBeenCalledWith(
      "/api/v1/business/b1/subcategories",
      { signal: undefined },
    );
  });

  it("posts a new node with an Idempotency-Key", async () => {
    mockPost.mockResolvedValue({
      data: { id: "n1", label: "Tacos", mainCategory: "Food", parentId: null, seeded: false, children: [] },
    });

    await createSubcategory("b-post", { label: "Tacos", mainCategory: "Food" });
    expect(mockPost).toHaveBeenCalledWith(
      "/api/v1/business/b-post/subcategories",
      { label: "Tacos", mainCategory: "Food" },
      { headers: { "Idempotency-Key": expect.any(String) } },
    );
  });

  it("reuses the create key across equivalent retries and rotates for a corrected payload or after success", async () => {
    mockPost
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({
        data: { id: "n-retry", label: "Tacos", mainCategory: "Food", parentId: null, seeded: false, children: [] },
      })
      .mockResolvedValueOnce({
        data: { id: "n-again", label: "Tacos", mainCategory: "Food", parentId: null, seeded: false, children: [] },
      })
      .mockResolvedValueOnce({
        data: { id: "n-other", label: "Pizza", mainCategory: "Food", parentId: null, seeded: false, children: [] },
      });

    await expect(
      createSubcategory("b-retry", {
        label: "  Tacos  ",
        mainCategory: "Food",
        parentId: "",
      }),
    ).rejects.toMatchObject({ code: "subcategoriesCreate.transport" });
    await expect(
      createSubcategory("b-retry", { mainCategory: "Food", label: "Tacos" }),
    ).resolves.toMatchObject({ id: "n-retry" });
    await expect(
      createSubcategory("b-retry", { label: "Tacos", mainCategory: "Food" }),
    ).resolves.toMatchObject({ id: "n-again" });
    await expect(
      createSubcategory("b-retry", { label: "Pizza", mainCategory: "Food" }),
    ).resolves.toMatchObject({ id: "n-other" });

    const keys = mockPost.mock.calls.map((call) => callHeader(call, 2));
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(keys[3]).not.toBe(keys[2]);
    expect(mockPost).toHaveBeenNthCalledWith(
      2,
      "/api/v1/business/b-retry/subcategories",
      { label: "Tacos", mainCategory: "Food" },
      { headers: { "Idempotency-Key": keys[0] } },
    );
  });

  it("reuses the delete key across a retry and rotates after success", async () => {
    mockDelete
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: { id: "n1" } })
      .mockResolvedValueOnce({ data: { id: "n1" } });

    await expect(deleteSubcategory("b-del", "n1")).rejects.toMatchObject({
      code: "subcategoriesDelete.transport",
    });
    await expect(deleteSubcategory("b-del", "n1")).resolves.toEqual({
      id: "n1",
    });
    await expect(deleteSubcategory("b-del", "n1")).resolves.toEqual({
      id: "n1",
    });

    const keys = mockDelete.mock.calls.map((call) => callHeader(call, 1));
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("patches a rename and deletes a node", async () => {
    mockPatch.mockResolvedValue({ data: { id: "n1", label: "Sides" } });
    mockDelete.mockResolvedValue({ data: { id: "n1" } });

    await renameSubcategory("b1", "n1", "Sides");
    await deleteSubcategory("b1", "n1");

    expect(mockPatch).toHaveBeenCalledWith(
      "/api/v1/business/b1/subcategories/n1",
      { label: "Sides" },
    );
    expect(mockDelete).toHaveBeenCalledWith(
      "/api/v1/business/b1/subcategories/n1",
      { headers: { "Idempotency-Key": expect.any(String) } },
    );
  });

  it("maps a forbidden fetch to a service error", async () => {
    const response = {
      status: 403,
      data: { type: "https://restaurant-pos.app/errors/forbidden" },
    } as AxiosResponse;
    mockGet.mockRejectedValue(
      new AxiosError("Forbidden", "ERR_BAD_REQUEST", undefined, undefined, response),
    );

    await expect(fetchSubcategoryTree("b1")).rejects.toMatchObject({
      code: "subcategoriesFetch.forbidden",
      status: 403,
    });
  });
});
