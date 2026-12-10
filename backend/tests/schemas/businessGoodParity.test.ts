import { describe, it, expect } from "vitest";
import type { z } from "zod";

import BusinessGood from "../../src/models/businessGood.ts";
import {
  businessGoodIdParamsSchema,
  businessGoodsByBusinessParamsSchema,
  createBusinessGoodBodySchema,
  updateBusinessGoodBodySchema,
} from "restaurant-pos-packages/schemas/businessGood";

/**
 * Parity between the businessGood DTOs and the Mongoose BusinessGood model:
 * every domain field a client may send must exist on the model, and every
 * server-owned field must exist on the model but never in a DTO.
 */

const allDtos: Record<string, z.ZodObject> = {
  createBusinessGoodBodySchema,
  updateBusinessGoodBodySchema,
  businessGoodIdParamsSchema,
  businessGoodsByBusinessParamsSchema,
};

const businessGoodOwns = (field: string): boolean =>
  Boolean(BusinessGood.schema.path(field));

describe("businessGood DTO ↔ model parity", () => {
  it("every create body field maps to a BusinessGood model field", () => {
    for (const key of Object.keys(createBusinessGoodBodySchema.shape)) {
      expect(
        businessGoodOwns(key),
        `${key} should map to a BusinessGood model field`,
      ).toBe(true);
    }
  });

  it("the create and update DTOs omit businessId because the path carries the venue", () => {
    expect(businessGoodOwns("businessId")).toBe(true);
    for (const schema of [createBusinessGoodBodySchema, updateBusinessGoodBodySchema]) {
      expect(Object.keys(schema.shape)).not.toContain("businessId");
    }
  });

  it("server-owned fields are on the model but in no DTO", () => {
    for (const field of [
      "costPrice",
      "suggestedSellingPrice",
      "images",
      "imagesUrl",
      "ingredients",
      "setMenuIds",
      "allergens",
      "grossProfitMarginDesired",
    ]) {
      expect(businessGoodOwns(field), `${field} should be on the model`).toBe(
        true,
      );
      for (const [name, schema] of Object.entries(allDtos)) {
        expect(
          Object.keys(schema.shape),
          `${name} should not accept ${field}`,
        ).not.toContain(field);
      }
    }
  });
});
