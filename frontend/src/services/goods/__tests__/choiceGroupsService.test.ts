import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createChoiceGroup,
  deleteChoiceGroup,
  updateChoiceGroup,
} from "../choiceGroupsService";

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

const groupInput = {
  name: "Doneness",
  required: true,
  choices: [{ label: "Rare" }, { label: "Medium" }],
};
const groupView = { id: "cg1", ...groupInput };

function headerKey(call: unknown[], configIndex: number): unknown {
  return (
    call[configIndex] as { headers?: Record<string, unknown> } | undefined
  )?.headers?.["Idempotency-Key"];
}

describe("choiceGroupsService keyed writes", () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockDelete.mockReset();
    mockPatch.mockReset();
  });

  it("reuses the create key across a retry and rotates for a corrected payload", async () => {
    mockPost
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: groupView })
      .mockResolvedValueOnce({ data: { ...groupView, id: "cg2" } });

    await expect(
      createChoiceGroup("b-cg", groupInput),
    ).rejects.toMatchObject({ code: "choiceGroupsCreate.transport" });
    await expect(
      createChoiceGroup("b-cg", { ...groupInput }),
    ).resolves.toEqual(groupView);
    await expect(
      createChoiceGroup("b-cg", { ...groupInput, name: "Spice" }),
    ).resolves.toEqual({ ...groupView, id: "cg2" });

    const keys = mockPost.mock.calls.map((call) => headerKey(call, 2));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("reuses the delete key across a retry and rotates after success", async () => {
    mockDelete
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ data: undefined })
      .mockResolvedValueOnce({ data: undefined });

    await expect(
      deleteChoiceGroup("b-cg-del", "cg1"),
    ).rejects.toMatchObject({ code: "choiceGroupsDelete.transport" });
    await expect(deleteChoiceGroup("b-cg-del", "cg1")).resolves.toBeUndefined();
    await expect(deleteChoiceGroup("b-cg-del", "cg1")).resolves.toBeUndefined();

    const keys = mockDelete.mock.calls.map((call) => headerKey(call, 1));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("keeps field edits as a natural repeat without a key header", async () => {
    mockPatch.mockResolvedValue({ data: groupView });

    await updateChoiceGroup("b-cg-upd", "cg1", groupInput);
    await updateChoiceGroup("b-cg-upd", "cg1", groupInput);

    expect(mockPatch).toHaveBeenNthCalledWith(
      1,
      "/api/v1/business/b-cg-upd/choice-groups/cg1",
      groupInput,
    );
    expect(mockPatch.mock.calls[0]).toHaveLength(2);
  });
});
