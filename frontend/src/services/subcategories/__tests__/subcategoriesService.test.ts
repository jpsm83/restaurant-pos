import { AxiosError, type AxiosResponse } from "axios";
import { beforeEach, describe, expect, it, vi } from "vitest";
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

  it("posts a new node", async () => {
    mockPost.mockResolvedValue({
      data: { id: "n1", label: "Tacos", mainCategory: "Food", parentId: null, seeded: false, children: [] },
    });

    await createSubcategory("b1", { label: "Tacos", mainCategory: "Food" });
    expect(mockPost).toHaveBeenCalledWith(
      "/api/v1/business/b1/subcategories",
      { label: "Tacos", mainCategory: "Food" },
    );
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
