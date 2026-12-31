import { describe, it, expect } from "vitest";
import { z } from "zod";
import { fulfilmentStatusEnums } from "restaurant-pos-packages/enums";

import {
  applyManualDiscountBodySchema,
  voidOrInvitationBodySchema,
} from "restaurant-pos-packages/schemas";
import {
  createDraftOrderBodySchema,
  editDraftOrderBodySchema,
  orderItemSchema,
  orderIdParamsSchema,
  ordersBySalesInstanceParamsSchema,
  ordersByUserParamsSchema,
  ordersIncludeDeletedQuerySchema,
  advanceFulfilmentBodySchema,
  advanceFulfilmentTargetValues,
  sendBatchBodySchema,
} from "restaurant-pos-packages/schemas/orders";

const VALID_ID = "507f1f77bcf86cd799439011";
const OTHER_ID = "507f191e810c19729de860ea";

const validChoiceSelection = {
  choiceGroupId: OTHER_ID,
  choiceLabel: "Medium",
};

const validDraftLine = {
  businessGoodId: VALID_ID,
  orderGrossPrice: 12.99,
  orderNetPrice: 12.99,
  orderCostPrice: 4,
};

const validDraftBody = {
  ...validDraftLine,
  salesInstanceId: VALID_ID,
  businessId: OTHER_ID,
};

describe("orderItemSchema", () => {
  it("accepts choice selections on a self-order line", () => {
    const parsed = orderItemSchema.parse({
      ...validDraftLine,
      choiceSelections: [validChoiceSelection],
    });
    expect(parsed.choiceSelections).toEqual([validChoiceSelection]);
  });

  it("rejects a choice selection with an unknown key", () => {
    expect(
      orderItemSchema.safeParse({
        ...validDraftLine,
        choiceSelections: [{ ...validChoiceSelection, price: 1 }],
      }).success,
    ).toBe(false);
  });
});

describe("createDraftOrderBodySchema", () => {
  it("accepts a minimal draft", () => {
    expect(createDraftOrderBodySchema.safeParse(validDraftBody).success).toBe(
      true,
    );
  });

  it("coerces numeric-string prices", () => {
    const parsed = createDraftOrderBodySchema.parse({
      ...validDraftBody,
      orderGrossPrice: "12.99",
      orderNetPrice: "12.99",
      orderCostPrice: "4",
    });
    expect(parsed.orderGrossPrice).toBe(12.99);
    expect(parsed.orderCostPrice).toBe(4);
  });

  it("requires the line fields, salesInstanceId and businessId", () => {
    expect(createDraftOrderBodySchema.safeParse({}).success).toBe(false);
    expect(
      createDraftOrderBodySchema.safeParse({ ...validDraftBody, salesInstanceId: undefined })
        .success,
    ).toBe(false);
    expect(
      createDraftOrderBodySchema.safeParse({ ...validDraftBody, businessGoodId: undefined })
        .success,
    ).toBe(false);
    expect(
      createDraftOrderBodySchema.safeParse({ ...validDraftBody, orderGrossPrice: undefined })
        .success,
    ).toBe(false);
  });

  it("rejects a malformed salesInstanceId, businessId or businessGoodId", () => {
    expect(
      createDraftOrderBodySchema.safeParse({ ...validDraftBody, salesInstanceId: "nope" })
        .success,
    ).toBe(false);
    expect(
      createDraftOrderBodySchema.safeParse({ ...validDraftBody, businessId: "nope" }).success,
    ).toBe(false);
    expect(
      createDraftOrderBodySchema.safeParse({ ...validDraftBody, businessGoodId: "nope" })
        .success,
    ).toBe(false);
  });

  it("rejects client-supplied work-day and report-identity fields", () => {
    expect(
      createDraftOrderBodySchema.safeParse({
        ...validDraftBody,
        dailyReferenceNumber: 20260324,
      }).success,
    ).toBe(false);
    expect(
      createDraftOrderBodySchema.safeParse({
        ...validDraftBody,
        workDay: "2026-10-12",
      }).success,
    ).toBe(false);
  });

  it("accepts optional addOns, choiceSelections, allergens, promotionApplyed and comments", () => {
    const parsed = createDraftOrderBodySchema.parse({
      ...validDraftBody,
      addOns: [OTHER_ID],
      choiceSelections: [validChoiceSelection],
      allergens: ["Gluten", "Milk"],
      promotionApplyed: "Lunch 2x1",
      comments: "No onions",
    });
    expect(parsed.addOns).toEqual([OTHER_ID]);
    expect(parsed.choiceSelections).toEqual([validChoiceSelection]);
    expect(parsed.allergens).toEqual(["Gluten", "Milk"]);
  });

  it("rejects a choice selection with a malformed choiceGroupId or a missing label", () => {
    expect(
      createDraftOrderBodySchema.safeParse({
        ...validDraftBody,
        choiceSelections: [{ choiceGroupId: "nope", choiceLabel: "Medium" }],
      }).success,
    ).toBe(false);
    expect(
      createDraftOrderBodySchema.safeParse({
        ...validDraftBody,
        choiceSelections: [{ choiceGroupId: OTHER_ID }],
      }).success,
    ).toBe(false);
  });

  it("rejects a choice selection with an unknown key", () => {
    expect(
      createDraftOrderBodySchema.safeParse({
        ...validDraftBody,
        choiceSelections: [
          { choiceGroupId: OTHER_ID, choiceLabel: "Medium", price: 1 },
        ],
      }).success,
    ).toBe(false);
  });

  it("rejects an allergen outside the shared enum", () => {
    expect(
      createDraftOrderBodySchema.safeParse({
        ...validDraftBody,
        allergens: ["gluten"],
      }).success,
    ).toBe(false);
  });

  it("rejects a malformed addOn id", () => {
    expect(
      createDraftOrderBodySchema.safeParse({ ...validDraftBody, addOns: ["nope"] })
        .success,
    ).toBe(false);
  });

  it("sanitizes comments as free text (HTML stripped, newlines kept)", () => {
    const parsed = createDraftOrderBodySchema.parse({
      ...validDraftBody,
      comments: "  <b>No</b> onions\n\n\nplease  ",
    });
    expect(parsed.comments).toBe("No onions\n\nplease");
  });

  it("rejects unknown keys on the body", () => {
    expect(
      createDraftOrderBodySchema.safeParse({ ...validDraftBody, isAdmin: true })
        .success,
    ).toBe(false);
  });

  it("rejects server-owned keys", () => {
    expect(
      createDraftOrderBodySchema.safeParse({
        ...validDraftBody,
        createdByUserId: VALID_ID,
      }).success,
    ).toBe(false);
    expect(
      createDraftOrderBodySchema.safeParse({ ...validDraftBody, billingStatus: "Paid" })
        .success,
    ).toBe(false);
    expect(
      createDraftOrderBodySchema.safeParse({ ...validDraftBody, orderStatus: "Draft" })
        .success,
    ).toBe(false);
    expect(
      createDraftOrderBodySchema.safeParse({
        ...validDraftBody,
        createdAt: new Date().toISOString(),
      }).success,
    ).toBe(false);
  });
});

describe("editDraftOrderBodySchema", () => {
  it("accepts a minimal edit", () => {
    expect(editDraftOrderBodySchema.safeParse(validDraftLine).success).toBe(true);
  });

  it("accepts a full edit with addOns, choiceSelections and comments", () => {
    const parsed = editDraftOrderBodySchema.parse({
      ...validDraftLine,
      addOns: [OTHER_ID],
      choiceSelections: [validChoiceSelection],
      allergens: ["Gluten"],
      comments: "Less salt",
    });
    expect(parsed.choiceSelections).toEqual([validChoiceSelection]);
    expect(parsed.comments).toBe("Less salt");
  });

  it("rejects salesInstanceId, businessId and dailyReferenceNumber (not editable)", () => {
    expect(
      editDraftOrderBodySchema.safeParse({
        ...validDraftLine,
        salesInstanceId: VALID_ID,
      }).success,
    ).toBe(false);
    expect(
      editDraftOrderBodySchema.safeParse({ ...validDraftLine, businessId: VALID_ID })
        .success,
    ).toBe(false);
    expect(
      editDraftOrderBodySchema.safeParse({
        ...validDraftLine,
        dailyReferenceNumber: 1,
      }).success,
    ).toBe(false);
  });

  it("rejects unknown and server-owned keys", () => {
    expect(
      editDraftOrderBodySchema.safeParse({ ...validDraftLine, extra: true }).success,
    ).toBe(false);
    expect(
      editDraftOrderBodySchema.safeParse({ ...validDraftLine, orderStatus: "Sent" })
        .success,
    ).toBe(false);
  });
});

describe("orderIdParamsSchema", () => {
  it("accepts a valid ObjectId", () => {
    expect(orderIdParamsSchema.safeParse({ orderId: VALID_ID }).success).toBe(
      true,
    );
  });

  it.each([{}, { orderId: "invalid-id" }])("rejects %j", (params) => {
    expect(orderIdParamsSchema.safeParse(params).success).toBe(false);
  });

  it("rejects unknown keys", () => {
    expect(
      orderIdParamsSchema.safeParse({ orderId: VALID_ID, extra: "x" }).success,
    ).toBe(false);
  });
});

describe("ordersBySalesInstanceParamsSchema", () => {
  it("accepts a valid salesInstanceId", () => {
    expect(
      ordersBySalesInstanceParamsSchema.safeParse({ salesInstanceId: VALID_ID })
        .success,
    ).toBe(true);
  });

  it("rejects a malformed salesInstanceId", () => {
    expect(
      ordersBySalesInstanceParamsSchema.safeParse({ salesInstanceId: "nope" })
        .success,
    ).toBe(false);
  });
});

describe("ordersByUserParamsSchema", () => {
  it("accepts a valid userId", () => {
    expect(
      ordersByUserParamsSchema.safeParse({ userId: VALID_ID }).success,
    ).toBe(true);
  });

  it("rejects a malformed userId", () => {
    expect(
      ordersByUserParamsSchema.safeParse({ userId: "nope" }).success,
    ).toBe(false);
  });
});

describe("ordersIncludeDeletedQuerySchema", () => {
  it("accepts an omitted includeDeleted", () => {
    expect(
      ordersIncludeDeletedQuerySchema.parse({}).includeDeleted,
    ).toBeUndefined();
  });

  it("treats a blank includeDeleted as omitted", () => {
    expect(
      ordersIncludeDeletedQuerySchema.parse({ includeDeleted: "" })
        .includeDeleted,
    ).toBeUndefined();
  });

  it("coerces string booleans", () => {
    expect(
      ordersIncludeDeletedQuerySchema.parse({ includeDeleted: "true" })
        .includeDeleted,
    ).toBe(true);
    expect(
      ordersIncludeDeletedQuerySchema.parse({ includeDeleted: "false" })
        .includeDeleted,
    ).toBe(false);
  });

  it("rejects a non-boolean includeDeleted and unknown keys", () => {
    expect(
      ordersIncludeDeletedQuerySchema.safeParse({ includeDeleted: "maybe" })
        .success,
    ).toBe(false);
    expect(
      ordersIncludeDeletedQuerySchema.safeParse({
        includeDeleted: true,
        deleted: true,
      }).success,
    ).toBe(false);
  });
});

describe("sendBatchBodySchema", () => {
  it("accepts one or more valid order ids", () => {
    expect(sendBatchBodySchema.safeParse({ orderIds: [VALID_ID] }).success).toBe(
      true,
    );
    expect(
      sendBatchBodySchema.safeParse({ orderIds: [VALID_ID, OTHER_ID] }).success,
    ).toBe(true);
  });

  it("rejects a missing or empty orderIds array", () => {
    expect(sendBatchBodySchema.safeParse({}).success).toBe(false);
    expect(sendBatchBodySchema.safeParse({ orderIds: [] }).success).toBe(false);
  });

  it("rejects a malformed order id", () => {
    expect(
      sendBatchBodySchema.safeParse({ orderIds: ["nope"] }).success,
    ).toBe(false);
    expect(
      sendBatchBodySchema.safeParse({ orderIds: [VALID_ID, "nope"] }).success,
    ).toBe(false);
  });

  it("rejects a non-array orderIds", () => {
    expect(sendBatchBodySchema.safeParse({ orderIds: VALID_ID }).success).toBe(
      false,
    );
  });

  it.each(["identificationCode", "fulfilmentStatus", "orderStatus", "businessId"])(
    "rejects the server-owned field %s",
    (field) => {
      expect(
        sendBatchBodySchema.safeParse({ orderIds: [VALID_ID], [field]: "x" })
          .success,
      ).toBe(false);
    },
  );
});

describe("advanceFulfilmentBodySchema", () => {
  it("accepts the next-step targets and nothing else", () => {
    expect([...advanceFulfilmentTargetValues]).toEqual(
      fulfilmentStatusEnums.filter((status) => status !== "Sent"),
    );
    for (const to of advanceFulfilmentTargetValues) {
      expect(advanceFulfilmentBodySchema.safeParse({ to }).success).toBe(true);
    }
  });

  it("rejects Sent, an unknown target, and a client-supplied fulfilment status", () => {
    expect(advanceFulfilmentBodySchema.safeParse({ to: "Sent" }).success).toBe(
      false,
    );
    expect(advanceFulfilmentBodySchema.safeParse({ to: "Cooking" }).success).toBe(
      false,
    );
    expect(advanceFulfilmentBodySchema.safeParse({}).success).toBe(false);
    expect(
      advanceFulfilmentBodySchema.safeParse({
        to: "Preparing",
        fulfilmentStatus: "Delivered",
      }).success,
    ).toBe(false);
  });
});

describe("applyManualDiscountBodySchema", () => {
  const valid = {
    discountPercentage: 25,
    reasonCode: "guestRecovery",
  };

  it("accepts a percentage and a reason code, and coerces a numeric string", () => {
    expect(applyManualDiscountBodySchema.safeParse(valid).success).toBe(true);
    const parsed = applyManualDiscountBodySchema.parse({
      ...valid,
      discountPercentage: "25",
    });
    expect(parsed.discountPercentage).toBe(25);
    expect(parsed.reasonCode).toBe("guestRecovery");
    expect(parsed.reasonNote).toBeUndefined();
  });

  it("accepts 100 and a short Other note, and drops a blank note", () => {
    const withNote = applyManualDiscountBodySchema.parse({
      discountPercentage: 100,
      reasonCode: "other",
      reasonNote: "  Guest asked  ",
    });
    expect(withNote.discountPercentage).toBe(100);
    expect(withNote.reasonNote).toBe("Guest asked");

    const blank = applyManualDiscountBodySchema.parse({
      ...valid,
      reasonNote: "   ",
    });
    expect(blank.reasonNote).toBeUndefined();
  });

  it("rejects a percentage of 0 or below, above 100, or not a number", () => {
    for (const discountPercentage of [0, -1, 100.01, "0", "nope"]) {
      expect(
        applyManualDiscountBodySchema.safeParse({ ...valid, discountPercentage })
          .success,
        String(discountPercentage),
      ).toBe(false);
    }
  });

  it("rejects a missing percentage or reason code, an over-long note, and unknown keys", () => {
    expect(applyManualDiscountBodySchema.safeParse({ reasonCode: "other" }).success).toBe(
      false,
    );
    expect(
      applyManualDiscountBodySchema.safeParse({ discountPercentage: 10 }).success,
    ).toBe(false);
    expect(
      applyManualDiscountBodySchema.safeParse({
        ...valid,
        reasonNote: "x".repeat(281),
      }).success,
    ).toBe(false);
    expect(
      applyManualDiscountBodySchema.safeParse({
        ...valid,
        billingReasonCode: "guestRecovery",
      }).success,
    ).toBe(false);
    expect(
      applyManualDiscountBodySchema.safeParse({ ...valid, billingStatus: "Open" })
        .success,
    ).toBe(false);
  });
});

describe("voidOrInvitationBodySchema", () => {
  it("accepts a reason code and a short Other note, and drops a blank note", () => {
    const parsed = voidOrInvitationBodySchema.parse({
      reasonCode: "wrongItem",
      reasonNote: "  Kitchen miss  ",
    });
    expect(parsed.reasonCode).toBe("wrongItem");
    expect(parsed.reasonNote).toBe("Kitchen miss");

    const blank = voidOrInvitationBodySchema.parse({
      reasonCode: "other",
      reasonNote: "   ",
    });
    expect(blank.reasonCode).toBe("other");
    expect(blank.reasonNote).toBeUndefined();
  });

  it("rejects a missing reason code, an over-long note, and unknown keys", () => {
    expect(voidOrInvitationBodySchema.safeParse({}).success).toBe(false);
    expect(
      voidOrInvitationBodySchema.safeParse({
        reasonCode: "other",
        reasonNote: "x".repeat(281),
      }).success,
    ).toBe(false);
    expect(
      voidOrInvitationBodySchema.safeParse({
        reasonCode: "wrongItem",
        billingStatus: "Void",
      }).success,
    ).toBe(false);
    expect(
      voidOrInvitationBodySchema.safeParse({
        reasonCode: "wrongItem",
        comments: "No onion",
      }).success,
    ).toBe(false);
  });
});

describe("server-owned fields are excluded from every orders DTO", () => {
  const dtoSchemas: Record<string, z.ZodObject> = {
    createDraftOrderBodySchema,
    editDraftOrderBodySchema,
    sendBatchBodySchema,
    orderIdParamsSchema,
    ordersBySalesInstanceParamsSchema,
    ordersByUserParamsSchema,
    ordersIncludeDeletedQuerySchema,
    voidOrInvitationBodySchema,
  };

  it.each(Object.entries(dtoSchemas))(
    "%s has no server-owned key",
    (_name, schema) => {
      const keys = Object.keys(schema.shape);
      expect(keys).not.toContain("dailyReferenceNumber");
      expect(keys).not.toContain("workDay");
      expect(keys).not.toContain("createdByUserId");
      expect(keys).not.toContain("createdAsRole");
      expect(keys).not.toContain("billingStatus");
      expect(keys).not.toContain("orderStatus");
      expect(keys).not.toContain("discountPercentage");
      expect(keys).not.toContain("deleted");
      expect(keys).not.toContain("deletedAt");
      expect(keys).not.toContain("deletedBy");
    },
  );
});
