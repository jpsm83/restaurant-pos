/**
 * Choice-group request DTOs — coercion, sanitization, empty/duplicate
 * choices, and rejection of priced (or otherwise extended) choice payloads.
 */
import { describe, expect, it } from "vitest";

import {
  choiceGroupByBusinessParamsSchema,
  choiceGroupIdParamsSchema,
  createChoiceGroupBodySchema,
  updateChoiceGroupBodySchema,
} from "restaurant-pos-packages/schemas/choiceGroup";

const VALID_ID = "507f1f77bcf86cd799439011";
const GROUP_ID = "507f1f77bcf86cd799439012";

const validCreate = {
  name: "Doneness",
  required: true,
  choices: [{ label: "Rare" }, { label: "Medium" }, { label: "Well done" }],
};

describe("createChoiceGroupBodySchema", () => {
  it("sanitizes the name and choice labels and coerces required", () => {
    const parsed = createChoiceGroupBodySchema.parse({
      name: "  <b>Doneness</b>\u0000  ",
      required: "true",
      choices: [{ label: "  <i>Rare</i>  " }, { label: "Medium" }],
    });
    expect(parsed).toEqual({
      name: "Doneness",
      required: true,
      choices: [{ label: "Rare" }, { label: "Medium" }],
    });
  });

  it("rejects a group with no choices", () => {
    expect(
      createChoiceGroupBodySchema.safeParse({
        ...validCreate,
        choices: [],
      }).success,
    ).toBe(false);
  });

  it("rejects the same label twice in one group", () => {
    expect(
      createChoiceGroupBodySchema.safeParse({
        ...validCreate,
        choices: [{ label: "Rare" }, { label: "rare" }],
      }).success,
    ).toBe(false);
  });

  it("rejects a price on a choice", () => {
    expect(
      createChoiceGroupBodySchema.safeParse({
        ...validCreate,
        choices: [{ label: "Rare", price: 1 }],
      }).success,
    ).toBe(false);
  });

  it("rejects cost, inventory, allergen, and prep fields on a choice", () => {
    for (const field of [
      "cost",
      "inventory",
      "allergen",
      "allergens",
      "preparationTime",
    ]) {
      expect(
        createChoiceGroupBodySchema.safeParse({
          ...validCreate,
          choices: [{ label: "Rare", [field]: 1 }],
        }).success,
        field,
      ).toBe(false);
    }
  });

  it("rejects unknown fields and a client payment id", () => {
    expect(
      createChoiceGroupBodySchema.safeParse({
        ...validCreate,
        paymentId: "pay_1",
      }).success,
    ).toBe(false);
    expect(
      createChoiceGroupBodySchema.safeParse({
        ...validCreate,
        businessId: VALID_ID,
      }).success,
    ).toBe(false);
  });
});

describe("updateChoiceGroupBodySchema", () => {
  it("accepts a rename, required flag, and replaced choices", () => {
    const parsed = updateChoiceGroupBodySchema.parse({
      name: "Spice",
      required: "false",
      choices: [{ label: "Mild" }, { label: "Hot" }],
    });
    expect(parsed).toEqual({
      name: "Spice",
      required: false,
      choices: [{ label: "Mild" }, { label: "Hot" }],
    });
  });

  it("rejects an empty choices list", () => {
    expect(
      updateChoiceGroupBodySchema.safeParse({
        name: "Spice",
        required: false,
        choices: [],
      }).success,
    ).toBe(false);
  });
});

describe("choice-group path params", () => {
  it("accepts venue and group ids", () => {
    expect(
      choiceGroupByBusinessParamsSchema.parse({ businessId: VALID_ID }),
    ).toEqual({ businessId: VALID_ID });
    expect(
      choiceGroupIdParamsSchema.parse({
        businessId: VALID_ID,
        choiceGroupId: GROUP_ID,
      }),
    ).toEqual({ businessId: VALID_ID, choiceGroupId: GROUP_ID });
  });
});
