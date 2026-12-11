import { describe, it, expect } from "vitest";
import { z } from "zod";

import {
  createSalesPointBodySchema,
  reactivateSalesPointBodySchema,
  salesPointIdParamsSchema,
  salesPointsByBusinessParamsSchema,
  salesPointsIncludeDeletedQuerySchema,
  servedSalesPointTypeEnums,
  updateSalesPointBodySchema,
} from "restaurant-pos-packages/schemas/salesPoints";

const VALID_ID = "507f1f77bcf86cd799439011";

const valid = {
  salesPointName: "Table 1",
  salesPointType: "table",
};

describe("createSalesPointBodySchema", () => {
  it("accepts the minimum required fields", () => {
    expect(createSalesPointBodySchema.safeParse(valid).success).toBe(true);
  });

  it("sanitizes the salesPointName (HTML stripped, whitespace collapsed)", () => {
    const parsed = createSalesPointBodySchema.parse({
      ...valid,
      salesPointName: "  <b>Table</b>   1  ",
    });
    expect(parsed.salesPointName).toBe("Table 1");
  });

  it("requires salesPointName and salesPointType", () => {
    expect(createSalesPointBodySchema.safeParse({}).success).toBe(false);
    expect(
      createSalesPointBodySchema.safeParse({ salesPointType: "table" }).success,
    ).toBe(false);
    expect(
      createSalesPointBodySchema.safeParse({ salesPointName: "Table 1" })
        .success,
    ).toBe(false);
  });

  it("rejects an empty salesPointName", () => {
    expect(
      createSalesPointBodySchema.safeParse({ ...valid, salesPointName: "   " })
        .success,
    ).toBe(false);
  });

  it("rejects businessId in the body (venue comes from the path)", () => {
    expect(
      createSalesPointBodySchema.safeParse({
        ...valid,
        businessId: VALID_ID,
      }).success,
    ).toBe(false);
  });

  it.each([...servedSalesPointTypeEnums])(
    "accepts the served salesPointType %s",
    (type) => {
      expect(
        createSalesPointBodySchema.safeParse({
          ...valid,
          salesPointType: type,
        }).success,
      ).toBe(true);
    },
  );

  it("normalizes the salesPointType to lower case", () => {
    const parsed = createSalesPointBodySchema.parse({
      ...valid,
      salesPointType: "  TaBlE  ",
    });
    expect(parsed.salesPointType).toBe("table");
  });

  it("rejects delivery on create", () => {
    expect(
      createSalesPointBodySchema.safeParse({
        ...valid,
        salesPointType: "delivery",
      }).success,
    ).toBe(false);
  });

  it("rejects kiosk on create", () => {
    expect(
      createSalesPointBodySchema.safeParse({
        ...valid,
        salesPointType: "kiosk",
      }).success,
    ).toBe(false);
  });

  it("rejects a salesPointType outside the served allow-list", () => {
    expect(
      createSalesPointBodySchema.safeParse({
        ...valid,
        salesPointType: "InvalidType",
      }).success,
    ).toBe(false);
  });

  it("rejects an empty salesPointType", () => {
    expect(
      createSalesPointBodySchema.safeParse({
        ...valid,
        salesPointType: "",
      }).success,
    ).toBe(false);
  });

  it("accepts a boolean selfOrdering and coerces string forms", () => {
    expect(
      createSalesPointBodySchema.parse({ ...valid, selfOrdering: false })
        .selfOrdering,
    ).toBe(false);
    expect(
      createSalesPointBodySchema.parse({ ...valid, selfOrdering: "true" })
        .selfOrdering,
    ).toBe(true);
    expect(
      createSalesPointBodySchema.parse({ ...valid, selfOrdering: "off" })
        .selfOrdering,
    ).toBe(false);
  });

  it("treats omitted selfOrdering as not provided (route defaults false)", () => {
    const parsed = createSalesPointBodySchema.parse(valid);
    expect(parsed.selfOrdering).toBeUndefined();
  });

  it("rejects a non-boolean selfOrdering", () => {
    expect(
      createSalesPointBodySchema.safeParse({ ...valid, selfOrdering: "maybe" })
        .success,
    ).toBe(false);
  });

  it("rejects the server-owned qrCode", () => {
    expect(
      createSalesPointBodySchema.safeParse({
        ...valid,
        qrCode: "https://example.com/qr.png",
      }).success,
    ).toBe(false);
  });

  it("rejects unknown keys", () => {
    expect(
      createSalesPointBodySchema.safeParse({ ...valid, isAdmin: true }).success,
    ).toBe(false);
  });
});

describe("salesPointsByBusinessParamsSchema", () => {
  it("accepts a valid ObjectId", () => {
    expect(
      salesPointsByBusinessParamsSchema.safeParse({ businessId: VALID_ID })
        .success,
    ).toBe(true);
  });

  it.each([{}, { businessId: "invalid-id" }])("rejects %j", (params) => {
    expect(salesPointsByBusinessParamsSchema.safeParse(params).success).toBe(
      false,
    );
  });

  it("rejects unknown keys", () => {
    expect(
      salesPointsByBusinessParamsSchema.safeParse({
        businessId: VALID_ID,
        extra: "x",
      }).success,
    ).toBe(false);
  });
});

describe("salesPointIdParamsSchema", () => {
  it("accepts a valid ObjectId pair", () => {
    expect(
      salesPointIdParamsSchema.safeParse({
        businessId: VALID_ID,
        salesPointId: VALID_ID,
      }).success,
    ).toBe(true);
  });

  it.each([
    {},
    { businessId: VALID_ID },
    { salesPointId: VALID_ID },
    { businessId: "invalid-id", salesPointId: VALID_ID },
  ])("rejects %j", (params) => {
    expect(salesPointIdParamsSchema.safeParse(params).success).toBe(false);
  });

  it("rejects unknown keys", () => {
    expect(
      salesPointIdParamsSchema.safeParse({
        businessId: VALID_ID,
        salesPointId: VALID_ID,
        extra: "x",
      }).success,
    ).toBe(false);
  });
});

describe("updateSalesPointBodySchema", () => {
  it("accepts an empty update", () => {
    expect(updateSalesPointBodySchema.safeParse({}).success).toBe(true);
  });

  it("sanitizes an updated salesPointName", () => {
    const parsed = updateSalesPointBodySchema.parse({
      salesPointName: "  <i>Patio</i>  2 ",
    });
    expect(parsed.salesPointName).toBe("Patio 2");
  });

  it("normalizes an updated salesPointType", () => {
    const parsed = updateSalesPointBodySchema.parse({
      salesPointType: "DELIVERY",
    });
    expect(parsed.salesPointType).toBe("delivery");
  });

  it("rejects a salesPointType outside the shared enum", () => {
    expect(
      updateSalesPointBodySchema.safeParse({ salesPointType: "nope" }).success,
    ).toBe(false);
  });

  it("coerces an updated selfOrdering", () => {
    expect(
      updateSalesPointBodySchema.parse({ selfOrdering: "yes" }).selfOrdering,
    ).toBe(true);
  });

  it("rejects the server-owned qrCode", () => {
    expect(
      updateSalesPointBodySchema.safeParse({ qrCode: "x" }).success,
    ).toBe(false);
  });

  it("rejects unknown keys", () => {
    expect(
      updateSalesPointBodySchema.safeParse({ businessId: VALID_ID }).success,
    ).toBe(false);
  });
});

describe("salesPointsIncludeDeletedQuerySchema", () => {
  it("accepts an omitted includeDeleted", () => {
    const parsed = salesPointsIncludeDeletedQuerySchema.parse({});
    expect(parsed.includeDeleted).toBeUndefined();
  });

  it("coerces string booleans", () => {
    expect(
      salesPointsIncludeDeletedQuerySchema.parse({ includeDeleted: "true" })
        .includeDeleted,
    ).toBe(true);
    expect(
      salesPointsIncludeDeletedQuerySchema.parse({ includeDeleted: "false" })
        .includeDeleted,
    ).toBe(false);
  });

  it("treats an empty-string includeDeleted as not provided", () => {
    const parsed = salesPointsIncludeDeletedQuerySchema.parse({
      includeDeleted: "",
    });
    expect(parsed.includeDeleted).toBeUndefined();
  });

  it("rejects a non-boolean includeDeleted", () => {
    expect(
      salesPointsIncludeDeletedQuerySchema.safeParse({ includeDeleted: "maybe" })
        .success,
    ).toBe(false);
  });

  it("rejects unknown keys", () => {
    expect(
      salesPointsIncludeDeletedQuerySchema.safeParse({
        includeDeleted: true,
        qrCode: "x",
      }).success,
    ).toBe(false);
  });
});

describe("reactivateSalesPointBodySchema", () => {
  it("accepts an empty body", () => {
    expect(reactivateSalesPointBodySchema.safeParse({}).success).toBe(true);
  });

  it("accepts a null or undefined body", () => {
    expect(reactivateSalesPointBodySchema.safeParse(null).success).toBe(true);
    expect(reactivateSalesPointBodySchema.safeParse(undefined).success).toBe(
      true,
    );
  });

  it("rejects unknown keys", () => {
    expect(
      reactivateSalesPointBodySchema.safeParse({ extra: true }).success,
    ).toBe(false);
  });
});

describe("server-owned fields are excluded from every salesPoints DTO", () => {
  const dtoSchemas: Record<string, z.ZodObject> = {
    createSalesPointBodySchema,
    salesPointsByBusinessParamsSchema,
    salesPointIdParamsSchema,
    updateSalesPointBodySchema,
    salesPointsIncludeDeletedQuerySchema,
  };

  it.each(Object.entries(dtoSchemas))(
    "%s has no server-owned key",
    (_name, schema) => {
      const keys = Object.keys(schema.shape);
      expect(keys).not.toContain("qrCode");
      expect(keys).not.toContain("createdAt");
      expect(keys).not.toContain("updatedAt");
    },
  );
});
