/**
 * Business-good request DTOs — coercion, sanitization, unknown fields,
 * minor-unit price, and whole-minute preparation time. Venue rules stay on
 * the HTTP seam.
 */
import { describe, it, expect } from "vitest";

import {
  businessGoodDetailQuerySchema,
  businessGoodIdParamsSchema,
  businessGoodsByBusinessParamsSchema,
  businessGoodsListQuerySchema,
  createBusinessGoodBodySchema,
  reactivateBusinessGoodBodySchema,
  taxInclusiveSellingPriceSchema,
  updateBusinessGoodBodySchema,
} from "restaurant-pos-packages/schemas/businessGood";

const VALID_ID = "507f1f77bcf86cd799439011";
const SUBCATEGORY_ID = "507f191e810c19729de860ea";

const CHOICE_GROUP_ID = "507f1f77bcf86cd799439011";

const validCreate = {
  name: "Cheese Burger",
  keyword: "cheese burger",
  mainCategory: "Food",
  subcategoryId: SUBCATEGORY_ID,
  taxCategory: "Food",
  sellingPrice: "12.99",
  preparationTime: "8",
  onMenu: "true",
  addOn: "false",
  choiceGroupIds: [],
};

describe("taxInclusiveSellingPriceSchema", () => {
  it("accepts zero and two-decimal amounts for USD-family currencies", () => {
    expect(taxInclusiveSellingPriceSchema("USD").parse(0)).toBe(0);
    expect(taxInclusiveSellingPriceSchema("EUR").parse("12.99")).toBe(12.99);
    expect(taxInclusiveSellingPriceSchema("GBP").parse("12.9")).toBe(12.9);
  });

  it("rejects extra fraction digits instead of rounding", () => {
    expect(
      taxInclusiveSellingPriceSchema("USD").safeParse("12.999").success,
    ).toBe(false);
    expect(taxInclusiveSellingPriceSchema("CHF").safeParse(1.234).success).toBe(
      false,
    );
  });

  it("requires a whole yen amount for JPY", () => {
    expect(taxInclusiveSellingPriceSchema("JPY").parse("13")).toBe(13);
    expect(taxInclusiveSellingPriceSchema("JPY").safeParse("12.5").success).toBe(
      false,
    );
  });

  it("rejects a negative amount", () => {
    expect(taxInclusiveSellingPriceSchema("USD").safeParse("-0.01").success).toBe(
      false,
    );
  });
});

describe("createBusinessGoodBodySchema", () => {
  it("accepts the required fields and coerces form strings", () => {
    const parsed = createBusinessGoodBodySchema.parse(validCreate);
    expect(parsed.onMenu).toBe(true);
    expect(parsed.addOn).toBe(false);
    expect(parsed.sellingPrice).toBe(12.99);
    expect(parsed.preparationTime).toBe(8);
    expect(parsed.description).toBeUndefined();
  });

  it("sanitizes structured text and strips markup from the description", () => {
    const parsed = createBusinessGoodBodySchema.parse({
      ...validCreate,
      name: "  <b>Cheese</b>   Burger ",
      keyword: "  cheese   burger  ",
      description: "  <b>Fresh</b>   and  <i>tasty</i>  ",
    });
    expect(parsed.name).toBe("Cheese Burger");
    expect(parsed.keyword).toBe("cheese burger");
    expect(parsed.description).toBe("Fresh and tasty");
  });

  it("treats a blank description as absent", () => {
    const parsed = createBusinessGoodBodySchema.parse({
      ...validCreate,
      description: "   ",
    });
    expect(parsed.description).toBeUndefined();
  });

  it("rejects a missing required field", () => {
    const { keyword: _drop, ...withoutKeyword } = validCreate;
    expect(
      createBusinessGoodBodySchema.safeParse(withoutKeyword).success,
    ).toBe(false);
  });

  it("rejects a supplier-only main category, Tip tax, and Set Menu is allowed", () => {
    expect(
      createBusinessGoodBodySchema.safeParse({
        ...validCreate,
        mainCategory: "Cleaning",
      }).success,
    ).toBe(false);
    expect(
      createBusinessGoodBodySchema.parse({
        ...validCreate,
        mainCategory: "Set Menu",
      }).mainCategory,
    ).toBe("Set Menu");
    expect(
      createBusinessGoodBodySchema.safeParse({
        ...validCreate,
        taxCategory: "Tip",
      }).success,
    ).toBe(false);
  });

  it("rejects a fractional preparation time", () => {
    expect(
      createBusinessGoodBodySchema.safeParse({
        ...validCreate,
        preparationTime: "1.5",
      }).success,
    ).toBe(false);
  });

  it("rejects a negative selling price and a negative preparation time", () => {
    expect(
      createBusinessGoodBodySchema.safeParse({
        ...validCreate,
        sellingPrice: "-1",
      }).success,
    ).toBe(false);
    expect(
      createBusinessGoodBodySchema.safeParse({
        ...validCreate,
        preparationTime: "-1",
      }).success,
    ).toBe(false);
  });

  it("rejects unknown fields, a client payment id, and composition fields", () => {
    for (const field of [
      "isAdmin",
      "paymentId",
      "costPrice",
      "suggestedSellingPrice",
      "grossProfitMarginDesired",
      "ingredients",
      "setMenuIds",
      "allergens",
      "available",
      "imagesUrl",
      "images",
      "imageIds",
      "businessId",
    ]) {
      expect(
        createBusinessGoodBodySchema.safeParse({
          ...validCreate,
          [field]: 1,
        }).success,
        field,
      ).toBe(false);
    }
  });
});

describe("updateBusinessGoodBodySchema", () => {
  it("accepts the same required fields as create and coerces form strings", () => {
    const parsed = updateBusinessGoodBodySchema.parse(validCreate);
    expect(parsed).toMatchObject({
      name: "Cheese Burger",
      keyword: "cheese burger",
      mainCategory: "Food",
      subcategoryId: SUBCATEGORY_ID,
      taxCategory: "Food",
      sellingPrice: 12.99,
      preparationTime: 8,
      onMenu: true,
      addOn: false,
    });
    expect(parsed.description).toBeUndefined();
  });

  it("rejects an omitted required field and a blank name", () => {
    const { keyword: _drop, ...withoutKeyword } = validCreate;
    expect(
      updateBusinessGoodBodySchema.safeParse(withoutKeyword).success,
    ).toBe(false);
    expect(
      updateBusinessGoodBodySchema.safeParse({ ...validCreate, name: "   " })
        .success,
    ).toBe(false);
  });

  it("sanitizes structured text and treats a blank description as absent", () => {
    const parsed = updateBusinessGoodBodySchema.parse({
      ...validCreate,
      name: "  <b>Double</b>   Burger ",
      description: "   ",
    });
    expect(parsed.name).toBe("Double Burger");
    expect(parsed.description).toBeUndefined();
  });

  it("rejects a fractional preparation time and a negative price", () => {
    expect(
      updateBusinessGoodBodySchema.safeParse({
        ...validCreate,
        preparationTime: "1.5",
      }).success,
    ).toBe(false);
    expect(
      updateBusinessGoodBodySchema.safeParse({
        ...validCreate,
        sellingPrice: "-1",
      }).success,
    ).toBe(false);
  });

  it("accepts imageIds keep-order and rejects client image URL payloads", () => {
    const parsed = updateBusinessGoodBodySchema.parse({
      ...validCreate,
      imageIds: ["507f1f77bcf86cd799439011"],
    });
    expect(parsed.imageIds).toEqual(["507f1f77bcf86cd799439011"]);
    expect(
      updateBusinessGoodBodySchema.safeParse({
        ...validCreate,
        imageIds: "[]",
      }).success,
    ).toBe(true);
    expect(
      updateBusinessGoodBodySchema.safeParse({
        ...validCreate,
        imagesUrl: ["https://cdn.example/a.jpg"],
      }).success,
    ).toBe(false);
    expect(
      updateBusinessGoodBodySchema.safeParse({
        ...validCreate,
        images: [{ id: "x", url: "https://cdn.example/a.jpg" }],
      }).success,
    ).toBe(false);
  });

  it("accepts ordered choiceGroupIds and JSON-encoded multipart form values", () => {
    expect(
      updateBusinessGoodBodySchema.parse({
        ...validCreate,
        choiceGroupIds: [CHOICE_GROUP_ID],
      }).choiceGroupIds,
    ).toEqual([CHOICE_GROUP_ID]);
    expect(
      createBusinessGoodBodySchema.parse({
        ...validCreate,
        choiceGroupIds: JSON.stringify([CHOICE_GROUP_ID]),
      }).choiceGroupIds,
    ).toEqual([CHOICE_GROUP_ID]);
  });

  it("rejects availability, composition, and payment fields", () => {
    for (const field of [
      "availability",
      "available",
      "imagesUrl",
      "ingredients",
      "costPrice",
      "allergens",
      "paymentId",
      "businessId",
      "deleted",
    ]) {
      expect(
        updateBusinessGoodBodySchema.safeParse({
          ...validCreate,
          [field]: 1,
        }).success,
        field,
      ).toBe(false);
    }
  });
});

describe("business-good path params and list query", () => {
  it("accept a valid ObjectId and reject a malformed one", () => {
    expect(
      businessGoodIdParamsSchema.safeParse({
        businessId: VALID_ID,
        businessGoodId: VALID_ID,
      }).success,
    ).toBe(true);
    expect(
      businessGoodIdParamsSchema.safeParse({
        businessId: VALID_ID,
        businessGoodId: "invalid-id",
      }).success,
    ).toBe(false);
    expect(
      businessGoodsByBusinessParamsSchema.safeParse({ businessId: VALID_ID })
        .success,
    ).toBe(true);
  });

  it("coerces addOn and includeDeleted and rejects unknown query keys", () => {
    expect(
      businessGoodsListQuerySchema.parse({ addOn: "true", includeDeleted: "false" }),
    ).toEqual({ addOn: true, includeDeleted: false });
    expect(
      businessGoodsListQuerySchema.safeParse({ extra: "x" }).success,
    ).toBe(false);
  });

  it("detail query accepts includeDeleted and rejects list-only addOn", () => {
    expect(
      businessGoodDetailQuerySchema.parse({ includeDeleted: "true" }),
    ).toEqual({ includeDeleted: true });
    expect(
      businessGoodDetailQuerySchema.safeParse({ addOn: true }).success,
    ).toBe(false);
  });

  it("reject unknown keys on path params", () => {
    expect(
      businessGoodIdParamsSchema.safeParse({
        businessId: VALID_ID,
        businessGoodId: VALID_ID,
        extra: "x",
      }).success,
    ).toBe(false);
  });

  it("accepts an empty reactivate body and rejects unknown fields", () => {
    expect(reactivateBusinessGoodBodySchema.parse(undefined)).toEqual({});
    expect(reactivateBusinessGoodBodySchema.parse({})).toEqual({});
    expect(
      reactivateBusinessGoodBodySchema.safeParse({ name: "Nope" }).success,
    ).toBe(false);
  });
});
