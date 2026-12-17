import { describe, it, expect } from "vitest";
import type { z } from "zod";

import Order from "../../src/models/order.ts";
import { allergensEnums } from "restaurant-pos-packages/enums";
import {
  createDraftOrderBodySchema,
  editDraftOrderBodySchema,
  applyManualDiscountBodySchema,
  voidOrInvitationBodySchema,
  orderItemSchema,
  orderIdParamsSchema,
  ordersBySalesInstanceParamsSchema,
  ordersByUserParamsSchema,
  ordersIncludeDeletedQuerySchema,
  sendBatchBodySchema,
} from "restaurant-pos-packages/schemas/orders";

/**
 * Parity between the orders DTOs and the Order model (the domain source of
 * truth): every field a client may send must exist on the model, and every
 * server-owned field must exist on the model but never in a DTO.
 */

const orderOwns = (field: string): boolean => Boolean(Order.schema.path(field));

const VALID_ID = "507f1f77bcf86cd799439011";

const allDtos: Record<string, z.ZodObject> = {
  createDraftOrderBodySchema,
  editDraftOrderBodySchema,
  applyManualDiscountBodySchema,
  voidOrInvitationBodySchema,
  sendBatchBodySchema,
  orderIdParamsSchema,
  ordersBySalesInstanceParamsSchema,
  ordersByUserParamsSchema,
  ordersIncludeDeletedQuerySchema,
};

/** Manual-discount keys that name the selection, not an Order field. */
const MANUAL_DISCOUNT_OPERATION_FIELDS = new Set(["reasonCode", "reasonNote"]);

describe("orders DTO ↔ model parity", () => {
  it("every order-item field maps to an Order model field", () => {
    for (const key of Object.keys(orderItemSchema.shape)) {
      expect(
        orderOwns(key),
        `orderItem.${key} should map to a model field`,
      ).toBe(true);
    }
  });

  it("every create-draft field maps to an Order model field", () => {
    for (const key of Object.keys(createDraftOrderBodySchema.shape)) {
      expect(
        orderOwns(key),
        `createDraftOrder.${key} should map to a model field`,
      ).toBe(true);
    }
  });

  it("every edit-draft field maps to an Order model field", () => {
    for (const key of Object.keys(editDraftOrderBodySchema.shape)) {
      expect(
        orderOwns(key),
        `editDraftOrder.${key} should map to a model field`,
      ).toBe(true);
    }
  });

  it("manual-discount fields map to Order or are the reason selection", () => {
    for (const key of Object.keys(applyManualDiscountBodySchema.shape)) {
      if (MANUAL_DISCOUNT_OPERATION_FIELDS.has(key)) continue;
      expect(
        orderOwns(key),
        `applyManualDiscount.${key} should map to a model field`,
      ).toBe(true);
    }
  });

  it("void and invitation fields are only the reason selection", () => {
    expect(Object.keys(voidOrInvitationBodySchema.shape).sort()).toEqual([
      "reasonCode",
      "reasonNote",
    ]);
  });

  it("discountPercentage is client-settable only on the manual-discount body", () => {
    expect(orderOwns("discountPercentage")).toBe(true);
    expect(Object.keys(applyManualDiscountBodySchema.shape)).toContain(
      "discountPercentage",
    );
    for (const [name, schema] of Object.entries(allDtos)) {
      if (name === "applyManualDiscountBodySchema") continue;
      expect(
        Object.keys(schema.shape),
        `${name} should not accept discountPercentage`,
      ).not.toContain("discountPercentage");
    }
  });

  it("server-owned fields are owned by Order but accepted by no DTO", () => {
    const serverOwned = [
      "createdByUserId",
      "createdAsRole",
      "billingStatus",
      "orderStatus",
      "components",
      "deleted",
      "deletedAt",
      "deletedBy",
    ];

    for (const field of serverOwned) {
      expect(orderOwns(field), `${field} should be owned by Order`).toBe(true);
      for (const [name, schema] of Object.entries(allDtos)) {
        expect(
          Object.keys(schema.shape),
          `${name} should not accept ${field}`,
        ).not.toContain(field);
      }
      expect(
        Object.keys(orderItemSchema.shape),
        `orderItem should not accept ${field}`,
      ).not.toContain(field);
    }
  });

  it("the DTO allergens match the shared allergens enum", () => {
    for (const allergen of allergensEnums) {
      const result = createDraftOrderBodySchema.safeParse({
        businessGoodId: VALID_ID,
        orderGrossPrice: 1,
        orderNetPrice: 1,
        orderCostPrice: 1,
        allergens: [allergen],
        salesInstanceId: VALID_ID,
        businessId: VALID_ID,
        dailyReferenceNumber: 1,
      });
      expect(result.success, `allergen ${allergen} should be accepted`).toBe(
        true,
      );
    }
  });
});
