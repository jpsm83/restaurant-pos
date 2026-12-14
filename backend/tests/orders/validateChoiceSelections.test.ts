/**
 * Unit tests for the pure `validateChoiceSelections` rule — database-free.
 *
 * The function takes already-loaded data (the good's assigned group ids and the
 * group definitions) and returns `{ ok: true }` or `{ ok: false; detail }`. It
 * never reads the database, so these tests run without any fixtures.
 */
import { describe, it, expect } from "vitest";
import { validateChoiceSelections } from "../../src/businessGoods/choiceGroups.ts";

const requiredGroup = {
  id: "group-required",
  name: "Doneness",
  required: true,
  choices: [{ label: "Rare" }, { label: "Medium" }, { label: "Well done" }],
};
const optionalGroup = {
  id: "group-optional",
  name: "Spice",
  required: false,
  choices: [{ label: "Mild" }, { label: "Hot" }],
};

const base = {
  choiceGroupIds: ["group-required", "group-optional"],
  groups: [requiredGroup, optionalGroup],
  selections: [{ choiceGroupId: "group-required", choiceLabel: "Medium" }],
};

describe("validateChoiceSelections", () => {
  it("accepts a required choice with an optional group left empty", () => {
    expect(validateChoiceSelections(base)).toEqual({ ok: true });
  });

  it("rejects a required group left unchosen", () => {
    expect(
      validateChoiceSelections({ ...base, selections: [] }),
    ).toEqual({
      ok: false,
      detail: "Choice group 'Doneness' requires a choice!",
    });
  });

  it("rejects two choices for the same group", () => {
    expect(
      validateChoiceSelections({
        ...base,
        selections: [
          { choiceGroupId: "group-required", choiceLabel: "Rare" },
          { choiceGroupId: "group-required", choiceLabel: "Medium" },
        ],
      }),
    ).toEqual({
      ok: false,
      detail: "Only one choice per group is allowed!",
    });
  });

  it("rejects an unknown choice label", () => {
    expect(
      validateChoiceSelections({
        ...base,
        selections: [{ choiceGroupId: "group-required", choiceLabel: "Raw" }],
      }),
    ).toEqual({
      ok: false,
      detail: "Choice label 'Raw' is not offered by group 'Doneness'!",
    });
  });

  it("rejects a group the good does not offer", () => {
    expect(
      validateChoiceSelections({
        ...base,
        selections: [{ choiceGroupId: "group-foreign", choiceLabel: "Fries" }],
      }),
    ).toEqual({
      ok: false,
      detail: "Choice group is not offered by this business good!",
    });
  });

  it("rejects a selection whose group was not loaded for the venue", () => {
    expect(
      validateChoiceSelections({
        choiceGroupIds: ["group-required", "group-optional"],
        groups: [requiredGroup], // the optional group is missing from the load
        selections: [{ choiceGroupId: "group-optional", choiceLabel: "Hot" }],
      }),
    ).toEqual({
      ok: false,
      detail: "Choice group not found in this venue!",
    });
  });
});
