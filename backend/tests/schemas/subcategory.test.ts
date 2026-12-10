/**
 * Subcategory DTO checks: sanitization and coercion only. Unknown keys and
 * a client paymentId are refused by the strict body schemas.
 */
import { describe, expect, it } from "vitest";

import {
  createSubcategoryBodySchema,
  subcategoryByBusinessParamsSchema,
  subcategoryIdParamsSchema,
  updateSubcategoryBodySchema,
} from "restaurant-pos-packages/schemas/subcategory";

const VALID_ID = "507f1f77bcf86cd799439011";
const PARENT_ID = "507f1f77bcf86cd799439012";

describe("createSubcategoryBodySchema", () => {
  it("strips markup and control characters from the label", () => {
    const parsed = createSubcategoryBodySchema.parse({
      label: "  <b>Tacos</b>\u0000  ",
      mainCategory: "Food",
    });
    expect(parsed).toEqual({ label: "Tacos", mainCategory: "Food" });
  });

  it("treats a blank parentId as omitted", () => {
    const parsed = createSubcategoryBodySchema.parse({
      label: "Tacos",
      mainCategory: "Food",
      parentId: "   ",
    });
    expect(parsed.parentId).toBeUndefined();
  });

  it("accepts a parentId ObjectId", () => {
    const parsed = createSubcategoryBodySchema.parse({
      label: "Tacos",
      mainCategory: "Food",
      parentId: PARENT_ID,
    });
    expect(parsed.parentId).toBe(PARENT_ID);
  });

  it("rejects a main category that is not sellable", () => {
    expect(
      createSubcategoryBodySchema.safeParse({
        label: "Tacos",
        mainCategory: "Cleaning",
      }).success,
    ).toBe(false);
  });

  it("rejects unknown fields", () => {
    expect(
      createSubcategoryBodySchema.safeParse({
        label: "Tacos",
        mainCategory: "Food",
        seeded: true,
      }).success,
    ).toBe(false);
  });
});

describe("updateSubcategoryBodySchema", () => {
  it("strips markup from a rename", () => {
    expect(
      updateSubcategoryBodySchema.parse({ label: "<i>Sides</i>" }).label,
    ).toBe("Sides");
  });

  it("rejects a parentId so reparenting cannot ride a rename", () => {
    expect(
      updateSubcategoryBodySchema.safeParse({
        label: "Sides",
        parentId: PARENT_ID,
      }).success,
    ).toBe(false);
  });
});

describe("subcategory params", () => {
  it("accepts venue and node ids", () => {
    expect(
      subcategoryByBusinessParamsSchema.parse({ businessId: VALID_ID }),
    ).toEqual({ businessId: VALID_ID });
    expect(
      subcategoryIdParamsSchema.parse({
        businessId: VALID_ID,
        subcategoryId: PARENT_ID,
      }),
    ).toEqual({ businessId: VALID_ID, subcategoryId: PARENT_ID });
  });
});
