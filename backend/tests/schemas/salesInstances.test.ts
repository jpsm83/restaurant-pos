import { describe, it, expect } from "vitest";

import {
  createDeliveryOrderBodySchema,
  createSalesInstanceBodySchema,
  createSelfOrderBodySchema,
  deliveryAddressSchema,
  openSelfOrderingTableBodySchema,
  patchStaffTabBodySchema,
  paymentMethodItemSchema,
  salesInstanceIdParamsSchema,
  salesInstancesByBusinessParamsSchema,
  salesInstancesByUserParamsSchema,
  salesInstancesIncludeDeletedQuerySchema,
  selfOrderingLocationIdParamsSchema,
  tabHandoverParamsSchema,
  transferOrdersBodySchema,
  transferSalesPointBodySchema,
  updateSalesInstanceBodySchema,
} from "restaurant-pos-packages/schemas/salesInstances";

const VALID_ID = "507f1f77bcf86cd799439011";
const OTHER_ID = "507f191e810c19729de860ea";

const createValid = {
  salesPointId: VALID_ID,
  guests: 2,
  businessId: OTHER_ID,
};

describe("createSalesInstanceBodySchema", () => {
  it("accepts the minimum required fields", () => {
    expect(createSalesInstanceBodySchema.safeParse(createValid).success).toBe(
      true,
    );
  });

  it("coerces a string guest count", () => {
    const parsed = createSalesInstanceBodySchema.parse({
      ...createValid,
      guests: "4",
    });
    expect(parsed.guests).toBe(4);
  });

  it("rejects a missing salesPointId, guests or businessId", () => {
    expect(createSalesInstanceBodySchema.safeParse({}).success).toBe(false);
    expect(
      createSalesInstanceBodySchema.safeParse({ ...createValid, guests: undefined })
        .success,
    ).toBe(false);
    expect(
      createSalesInstanceBodySchema.safeParse({
        ...createValid,
        businessId: undefined,
      }).success,
    ).toBe(false);
  });

  it("rejects a non-positive guest count", () => {
    expect(
      createSalesInstanceBodySchema.safeParse({ ...createValid, guests: 0 })
        .success,
    ).toBe(false);
  });

  it("rejects a malformed salesPointId", () => {
    expect(
      createSalesInstanceBodySchema.safeParse({
        ...createValid,
        salesPointId: "invalid-id",
      }).success,
    ).toBe(false);
  });

  it("sanitizes the clientName", () => {
    const parsed = createSalesInstanceBodySchema.parse({
      ...createValid,
      clientName: "  <b>John</b>   Doe ",
    });
    expect(parsed.clientName).toBe("John Doe");
  });

  it("rejects a client status and a client responsible employee", () => {
    expect(
      createSalesInstanceBodySchema.safeParse({
        ...createValid,
        salesInstanceStatus: "Occupied",
      }).success,
    ).toBe(false);
    expect(
      createSalesInstanceBodySchema.safeParse({
        ...createValid,
        responsibleByUserId: VALID_ID,
      }).success,
    ).toBe(false);
  });

  it("rejects the server-owned openedByUserId", () => {
    expect(
      createSalesInstanceBodySchema.safeParse({
        ...createValid,
        openedByUserId: VALID_ID,
      }).success,
    ).toBe(false);
  });

  it("rejects paymentId", () => {
    expect(
      createSalesInstanceBodySchema.safeParse({
        ...createValid,
        paymentId: "pay-123",
      }).success,
    ).toBe(false);
  });

  it("rejects unknown keys", () => {
    expect(
      createSalesInstanceBodySchema.safeParse({ ...createValid, isAdmin: true })
        .success,
    ).toBe(false);
  });
});

describe("patchStaffTabBodySchema", () => {
  it("coerces a string guest count", () => {
    const parsed = patchStaffTabBodySchema.parse({ guests: "4" });
    expect(parsed.guests).toBe(4);
  });

  it("sanitizes the client name", () => {
    const parsed = patchStaffTabBodySchema.parse({
      clientName: "  <b>Ana</b>   Ruiz ",
    });
    expect(parsed.clientName).toBe("Ana Ruiz");
  });

  it("rejects a non-positive guest count", () => {
    expect(patchStaffTabBodySchema.safeParse({ guests: 0 }).success).toBe(
      false,
    );
  });

  it("rejects a client status and a client responsible employee", () => {
    expect(
      patchStaffTabBodySchema.safeParse({ salesInstanceStatus: "Occupied" })
        .success,
    ).toBe(false);
    expect(
      patchStaffTabBodySchema.safeParse({ responsibleByUserId: VALID_ID })
        .success,
    ).toBe(false);
  });
});

describe("updateSalesInstanceBodySchema", () => {
  it("accepts an empty update", () => {
    expect(updateSalesInstanceBodySchema.safeParse({}).success).toBe(true);
  });

  it("accepts an ObjectId array", () => {
    const parsed = updateSalesInstanceBodySchema.parse({
      ordersIdsArr: [VALID_ID, OTHER_ID],
    });
    expect(parsed.ordersIdsArr).toEqual([VALID_ID, OTHER_ID]);
  });

  it("rejects a malformed id inside ordersIdsArr", () => {
    expect(
      updateSalesInstanceBodySchema.safeParse({ ordersIdsArr: ["nope"] }).success,
    ).toBe(false);
  });

  it("coerces the discountPercentage and guests numbers", () => {
    const parsed = updateSalesInstanceBodySchema.parse({
      discountPercentage: "10",
      guests: "3",
    });
    expect(parsed.discountPercentage).toBe(10);
    expect(parsed.guests).toBe(3);
  });

  it("coerces the cancel boolean", () => {
    expect(
      updateSalesInstanceBodySchema.parse({ cancel: "true" }).cancel,
    ).toBe(true);
  });

  it("sanitizes a reason code and accepts a named reason without a note", () => {
    const parsed = updateSalesInstanceBodySchema.parse({
      ordersNewBillingStatus: "Void",
      reasonCode: "  <b>wrongItem</b>  ",
    });
    expect(parsed.reasonCode).toBe("wrongItem");
    expect(parsed.reasonNote).toBeUndefined();
  });

  it("accepts and sanitizes an Other note", () => {
    const parsed = updateSalesInstanceBodySchema.parse({
      ordersNewBillingStatus: "Invitation",
      reasonCode: "other",
      reasonNote: "  <b>Guest</b> recovery   gesture ",
    });
    expect(parsed.reasonNote).toBe("Guest recovery gesture");
  });

  it("treats a blank reason note as absent", () => {
    const parsed = updateSalesInstanceBodySchema.parse({
      reasonCode: "other",
      reasonNote: "   ",
    });
    expect(parsed.reasonNote).toBeUndefined();
  });

  it("rejects an empty reason code and an over-long note", () => {
    expect(
      updateSalesInstanceBodySchema.safeParse({ reasonCode: "   " }).success,
    ).toBe(false);
    expect(
      updateSalesInstanceBodySchema.safeParse({
        reasonCode: "other",
        reasonNote: "a".repeat(281),
      }).success,
    ).toBe(false);
  });

  it("rejects the retired free-text voidReason field", () => {
    expect(
      updateSalesInstanceBodySchema.safeParse({ voidReason: "Wrong item" })
        .success,
    ).toBe(false);
  });

  it("rejects an invalid salesInstanceStatus", () => {
    expect(
      updateSalesInstanceBodySchema.safeParse({ salesInstanceStatus: "Nope" })
        .success,
    ).toBe(false);
  });

  it("rejects an invalid ordersNewBillingStatus", () => {
    expect(
      updateSalesInstanceBodySchema.safeParse({
        ordersNewBillingStatus: "Bogus",
      }).success,
    ).toBe(false);
  });

  it("rejects a malformed toSalesInstanceId", () => {
    expect(
      updateSalesInstanceBodySchema.safeParse({ toSalesInstanceId: "bad" })
        .success,
    ).toBe(false);
  });

  it("rejects a malformed paymentMethodArr entry", () => {
    expect(
      updateSalesInstanceBodySchema.safeParse({
        paymentMethodArr: [{ paymentMethodType: "Cash" }],
      }).success,
    ).toBe(false);
  });

  it("rejects the server-owned dailyReferenceNumber", () => {
    expect(
      updateSalesInstanceBodySchema.safeParse({ dailyReferenceNumber: 1 })
        .success,
    ).toBe(false);
  });

  it("rejects paymentId", () => {
    expect(
      updateSalesInstanceBodySchema.safeParse({ paymentId: "pay-123" }).success,
    ).toBe(false);
  });

  it("rejects unknown keys", () => {
    expect(
      updateSalesInstanceBodySchema.safeParse({ openedAsRole: "employee" })
        .success,
    ).toBe(false);
  });
});

describe("paymentMethodItemSchema", () => {
  it("accepts a cash payment and coerces the total", () => {
    const parsed = paymentMethodItemSchema.parse({
      paymentMethodType: "Cash",
      methodBranch: "Cash",
      methodSalesTotal: "12.5",
    });
    expect(parsed.methodSalesTotal).toBe(12.5);
  });

  it("rejects unknown keys", () => {
    expect(
      paymentMethodItemSchema.safeParse({
        paymentMethodType: "Cash",
        methodBranch: "Cash",
        methodSalesTotal: 1,
        extra: "x",
      }).success,
    ).toBe(false);
  });
});

describe("salesInstances params schemas", () => {
  it("accepts a valid salesInstanceId", () => {
    expect(
      salesInstanceIdParamsSchema.safeParse({ salesInstanceId: VALID_ID })
        .success,
    ).toBe(true);
  });

  it("rejects a malformed salesInstanceId", () => {
    expect(
      salesInstanceIdParamsSchema.safeParse({ salesInstanceId: "invalid" })
        .success,
    ).toBe(false);
  });

  it("validates the business and user param ids", () => {
    expect(
      salesInstancesByBusinessParamsSchema.safeParse({ businessId: VALID_ID })
        .success,
    ).toBe(true);
    expect(
      salesInstancesByUserParamsSchema.safeParse({ userId: "bad" }).success,
    ).toBe(false);
  });

  it("validates the transferSalesPoint body", () => {
    expect(
      transferSalesPointBodySchema.safeParse({ salesPointId: VALID_ID }).success,
    ).toBe(true);
    expect(
      transferSalesPointBodySchema.safeParse({ salesPointId: "bad" }).success,
    ).toBe(false);
  });

  it("rejects paymentId on the transfer body", () => {
    expect(
      transferSalesPointBodySchema.safeParse({
        salesPointId: VALID_ID,
        paymentId: "pay-123",
      }).success,
    ).toBe(false);
  });
});

describe("tabHandoverParamsSchema", () => {
  it("accepts a valid salesInstanceId", () => {
    expect(
      tabHandoverParamsSchema.safeParse({ salesInstanceId: VALID_ID }).success,
    ).toBe(true);
  });

  it("rejects a malformed salesInstanceId", () => {
    expect(
      tabHandoverParamsSchema.safeParse({ salesInstanceId: "invalid" }).success,
    ).toBe(false);
  });

  it("rejects a missing salesInstanceId", () => {
    expect(tabHandoverParamsSchema.safeParse({}).success).toBe(false);
  });

  it("rejects a client responsible employee and a PIN body", () => {
    expect(
      tabHandoverParamsSchema.safeParse({
        salesInstanceId: VALID_ID,
        responsibleByUserId: VALID_ID,
      }).success,
    ).toBe(false);
    expect(
      tabHandoverParamsSchema.safeParse({ salesInstanceId: VALID_ID, pin: "1234" })
        .success,
    ).toBe(false);
  });
});

describe("salesInstancesIncludeDeletedQuerySchema", () => {
  it("accepts an omitted includeDeleted", () => {
    const parsed = salesInstancesIncludeDeletedQuerySchema.parse({});
    expect(parsed.includeDeleted).toBeUndefined();
  });

  it("coerces string booleans", () => {
    expect(
      salesInstancesIncludeDeletedQuerySchema.parse({ includeDeleted: "true" })
        .includeDeleted,
    ).toBe(true);
    expect(
      salesInstancesIncludeDeletedQuerySchema.parse({ includeDeleted: "false" })
        .includeDeleted,
    ).toBe(false);
  });

  it("rejects a non-boolean includeDeleted", () => {
    expect(
      salesInstancesIncludeDeletedQuerySchema.safeParse({
        includeDeleted: "maybe",
      }).success,
    ).toBe(false);
  });

  it("rejects an unknown paymentId key", () => {
    expect(
      salesInstancesIncludeDeletedQuerySchema.safeParse({
        includeDeleted: true,
        paymentId: "pay-123",
      }).success,
    ).toBe(false);
  });
});

const validAddress = {
  country: "USA",
  state: "CA",
  city: "LA",
  street: "Main",
  buildingNumber: "1",
  postCode: "90001",
};

const validOrder = {
  businessGoodId: VALID_ID,
  orderGrossPrice: 10,
  orderNetPrice: 10,
  orderCostPrice: 3,
};

const validPayment = {
  paymentMethodType: "Cash",
  methodBranch: "Cash",
  methodSalesTotal: 10,
};

describe("deliveryAddressSchema", () => {
  it("accepts the required fields", () => {
    expect(deliveryAddressSchema.safeParse(validAddress).success).toBe(true);
  });

  it("accepts the optional fields and coordinates", () => {
    const parsed = deliveryAddressSchema.parse({
      ...validAddress,
      doorNumber: "3A",
      complement: "floor 2",
      region: "West",
      additionalDetails: "ring the bell",
      coordinates: [10, 20],
    });
    expect(parsed.doorNumber).toBe("3A");
    expect(parsed.coordinates).toEqual([10, 20]);
  });

  it("sanitizes a text field", () => {
    const parsed = deliveryAddressSchema.parse({
      ...validAddress,
      city: "  <b>Los</b>   Angeles ",
    });
    expect(parsed.city).toBe("Los Angeles");
  });

  it("rejects a missing or empty required field", () => {
    expect(
      deliveryAddressSchema.safeParse({ ...validAddress, postCode: undefined })
        .success,
    ).toBe(false);
    expect(
      deliveryAddressSchema.safeParse({ ...validAddress, city: "   " }).success,
    ).toBe(false);
  });

  it("rejects a malformed coordinates tuple", () => {
    expect(
      deliveryAddressSchema.safeParse({ ...validAddress, coordinates: [10] })
        .success,
    ).toBe(false);
  });

  it("rejects unknown keys", () => {
    expect(
      deliveryAddressSchema.safeParse({ ...validAddress, extra: "x" }).success,
    ).toBe(false);
  });
});

describe("selfOrderingLocationIdParamsSchema", () => {
  it("accepts a valid id and rejects a malformed one", () => {
    expect(
      selfOrderingLocationIdParamsSchema.safeParse({
        selfOrderingLocationId: VALID_ID,
      }).success,
    ).toBe(true);
    expect(
      selfOrderingLocationIdParamsSchema.safeParse({
        selfOrderingLocationId: "bad",
      }).success,
    ).toBe(false);
  });
});

describe("openSelfOrderingTableBodySchema", () => {
  it("defaults guests to 1 when omitted", () => {
    const parsed = openSelfOrderingTableBodySchema.parse({ businessId: VALID_ID });
    expect(parsed.guests).toBe(1);
  });

  it("coerces a string guest count", () => {
    const parsed = openSelfOrderingTableBodySchema.parse({
      businessId: VALID_ID,
      guests: "3",
    });
    expect(parsed.guests).toBe(3);
  });

  it("rejects a missing businessId and unknown keys", () => {
    expect(openSelfOrderingTableBodySchema.safeParse({}).success).toBe(false);
    expect(
      openSelfOrderingTableBodySchema.safeParse({
        businessId: VALID_ID,
        openedByUserId: VALID_ID,
      }).success,
    ).toBe(false);
  });

  it("sanitizes an optional client name", () => {
    const parsed = openSelfOrderingTableBodySchema.parse({
      businessId: VALID_ID,
      clientName: "  <b>Ana</b>   Ruiz ",
    });
    expect(parsed.clientName).toBe("Ana Ruiz");
  });

  it("rejects a client status and a client responsible employee", () => {
    expect(
      openSelfOrderingTableBodySchema.safeParse({
        businessId: VALID_ID,
        salesInstanceStatus: "Occupied",
      }).success,
    ).toBe(false);
    expect(
      openSelfOrderingTableBodySchema.safeParse({
        businessId: VALID_ID,
        responsibleByUserId: VALID_ID,
      }).success,
    ).toBe(false);
  });

  it("rejects paymentId", () => {
    expect(
      openSelfOrderingTableBodySchema.safeParse({
        businessId: VALID_ID,
        paymentId: "pay-123",
      }).success,
    ).toBe(false);
  });
});

describe("createDeliveryOrderBodySchema", () => {
  const validDelivery = {
    businessId: VALID_ID,
    ordersArr: [validOrder],
    paymentMethodArr: [validPayment],
  };

  it("accepts a valid delivery body", () => {
    expect(createDeliveryOrderBodySchema.safeParse(validDelivery).success).toBe(
      true,
    );
  });

  it("accepts an optional deliveryAddress", () => {
    const parsed = createDeliveryOrderBodySchema.parse({
      ...validDelivery,
      deliveryAddress: validAddress,
    });
    expect(parsed.deliveryAddress?.city).toBe("LA");
  });

  it("rejects a client paymentId", () => {
    expect(
      createDeliveryOrderBodySchema.safeParse({
        ...validDelivery,
        paymentId: "pay-123",
      }).success,
    ).toBe(false);
  });

  it("rejects a malformed order id", () => {
    expect(
      createDeliveryOrderBodySchema.safeParse({
        ...validDelivery,
        ordersArr: [{ ...validOrder, businessGoodId: "bad" }],
      }).success,
    ).toBe(false);
  });

  it("rejects the server-owned salesInstanceStatus", () => {
    expect(
      createDeliveryOrderBodySchema.safeParse({
        ...validDelivery,
        salesInstanceStatus: "Occupied",
      }).success,
    ).toBe(false);
  });
});

describe("transferOrdersBodySchema", () => {
  const base = { sourceSalesInstanceId: VALID_ID };

  it("canonicalizes selected ids as sorted unique sets", () => {
    const draft = transferOrdersBodySchema.parse({
      ...base,
      mode: "drafts",
      orderIds: [OTHER_ID, VALID_ID, OTHER_ID],
    });
    expect(draft.orderIds).toEqual([OTHER_ID, VALID_ID].sort());

    const batch = transferOrdersBodySchema.parse({
      ...base,
      mode: "batches",
      batchIds: [VALID_ID, OTHER_ID, VALID_ID],
    });
    expect(batch.batchIds).toEqual([OTHER_ID, VALID_ID].sort());
  });

  it("treats an empty selection array the same as an omitted selection", () => {
    const withEmpty = transferOrdersBodySchema.parse({
      ...base,
      mode: "fullContents",
      orderIds: [],
      batchIds: [],
    });
    expect(withEmpty.orderIds).toBeUndefined();
    expect(withEmpty.batchIds).toBeUndefined();

    const omitted = transferOrdersBodySchema.parse({
      ...base,
      mode: "fullContents",
    });
    expect(withEmpty).toEqual(omitted);
  });

  it("rejects a selection that does not match the mode", () => {
    expect(
      transferOrdersBodySchema.safeParse({
        ...base,
        mode: "drafts",
        orderIds: [],
      }).success,
    ).toBe(false);
    expect(
      transferOrdersBodySchema.safeParse({
        ...base,
        mode: "fullContents",
        batchIds: [VALID_ID],
      }).success,
    ).toBe(false);
  });
});

describe("createSelfOrderBodySchema", () => {
  const validSelfOrder = {
    businessId: VALID_ID,
    ordersArr: [validOrder],
    paymentMethodArr: [validPayment],
  };

  it("accepts a valid self-order body", () => {
    expect(createSelfOrderBodySchema.safeParse(validSelfOrder).success).toBe(
      true,
    );
  });

  it("rejects a client paymentId", () => {
    expect(
      createSelfOrderBodySchema.safeParse({
        ...validSelfOrder,
        paymentId: "pay-456",
      }).success,
    ).toBe(false);
  });

  it("requires ordersArr and paymentMethodArr", () => {
    expect(
      createSelfOrderBodySchema.safeParse({
        businessId: VALID_ID,
        ordersArr: [validOrder],
      }).success,
    ).toBe(false);
    expect(
      createSelfOrderBodySchema.safeParse({
        businessId: VALID_ID,
        paymentMethodArr: [validPayment],
      }).success,
    ).toBe(false);
  });

  it("rejects unknown keys", () => {
    expect(
      createSelfOrderBodySchema.safeParse({
        ...validSelfOrder,
        dailyReferenceNumber: 1,
      }).success,
    ).toBe(false);
  });
});
