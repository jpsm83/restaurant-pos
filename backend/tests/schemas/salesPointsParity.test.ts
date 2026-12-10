import { describe, it, expect } from "vitest";
import type { z } from "zod";

import SalesPoint from "../../src/models/salesPoint.ts";
import {
  createSalesPointBodySchema,
  salesPointIdParamsSchema,
  salesPointsByBusinessParamsSchema,
  salesPointsIncludeDeletedQuerySchema,
  servedSalesPointTypeEnums,
  updateSalesPointBodySchema,
} from "restaurant-pos-packages/schemas/salesPoints";

/**
 * Parity between the salesPoints DTOs and the SalesPoint model (the domain
 * source of truth): every field a client may send must exist on the model, and
 * every server-owned field must exist on the model but never in a DTO.
 */

const VALID_ID = "507f1f77bcf86cd799439011";

const salesPointOwns = (field: string): boolean =>
  Boolean(SalesPoint.schema.path(field));

const allDtos: Record<string, z.ZodObject> = {
  createSalesPointBodySchema,
  salesPointsByBusinessParamsSchema,
  salesPointIdParamsSchema,
  updateSalesPointBodySchema,
  salesPointsIncludeDeletedQuerySchema,
};

describe("salesPoints DTO ↔ model parity", () => {
  it("every create-salesPoint field maps to a SalesPoint model field", () => {
    for (const key of Object.keys(createSalesPointBodySchema.shape)) {
      expect(
        salesPointOwns(key),
        `createSalesPoint.${key} should map to a model field`,
      ).toBe(true);
    }
  });

  it("every update-salesPoint field maps to a SalesPoint model field", () => {
    for (const key of Object.keys(updateSalesPointBodySchema.shape)) {
      expect(
        salesPointOwns(key),
        `updateSalesPoint.${key} should map to a model field`,
      ).toBe(true);
    }
  });

  it("qrCode is owned by SalesPoint but accepted by no DTO", () => {
    expect(salesPointOwns("qrCode")).toBe(true);
    for (const [name, schema] of Object.entries(allDtos)) {
      expect(
        Object.keys(schema.shape),
        `${name} should not accept qrCode`,
      ).not.toContain("qrCode");
    }
  });

  it("the create DTO accepts every served type and rejects delivery", () => {
    for (const type of servedSalesPointTypeEnums) {
      const result = createSalesPointBodySchema.safeParse({
        salesPointName: "Table 1",
        salesPointType: type,
      });
      expect(result.success, `salesPointType ${type} should be accepted`).toBe(
        true,
      );
    }

    expect(
      createSalesPointBodySchema.safeParse({
        salesPointName: "Table 1",
        salesPointType: "delivery",
      }).success,
    ).toBe(false);
  });

  it("the create DTO rejects a value outside the served allow-list", () => {
    const result = createSalesPointBodySchema.safeParse({
      salesPointName: "Table 1",
      salesPointType: "not-a-type",
    });
    expect(result.success).toBe(false);
  });

  it("path params carry businessId for venue scope and the create body does not", () => {
    expect(salesPointOwns("businessId")).toBe(true);
    expect(
      salesPointsByBusinessParamsSchema.safeParse({ businessId: VALID_ID })
        .success,
    ).toBe(true);
    expect(
      createSalesPointBodySchema.safeParse({
        salesPointName: "Table 1",
        salesPointType: "table",
        businessId: VALID_ID,
      }).success,
    ).toBe(false);
  });
});
