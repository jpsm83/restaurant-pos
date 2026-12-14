/**
 * Service tests for finalizeOrdersBillingStatus reason enforcement (Phase 3.3).
 *
 * Finalization derives the act (void vs invitation) from `finalStatus` and
 * validates code membership / retirement / note rules through
 * `resolveOperationalReason`, instead of trusting a caller-passed resolved
 * reason. A resolution failure is returned as a string and nothing is written.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import mongoose, { Types } from "mongoose";
import finalizeOrdersBillingStatus from "../../src/orders/finalizeOrdersBillingStatus.ts";
import { createTestBusiness } from "../helpers/fixtures.ts";
import User from "../../src/models/user.ts";
import SalesPoint from "../../src/models/salesPoint.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import Order from "../../src/models/order.ts";
import DailySalesReport from "../../src/models/dailySalesReport.ts";

// A synthetic retired code proves the rejection without retiring a product
// code in this slice.
vi.mock("restaurant-pos-packages/operationalReasons", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("restaurant-pos-packages/operationalReasons")
    >();
  const catalogues = {
    ...actual.OPERATIONAL_REASON_CATALOGUES,
    void: [
      ...actual.OPERATIONAL_REASON_CATALOGUES.void,
      {
        code: "retiredVoidReason",
        label: "Retired void reason",
        retired: true,
        allowsNote: false,
      },
    ],
    invitation: [
      ...actual.OPERATIONAL_REASON_CATALOGUES.invitation,
      {
        code: "retiredInvitationReason",
        label: "Retired invitation reason",
        retired: true,
        allowsNote: false,
      },
    ],
  };

  return {
    ...actual,
    OPERATIONAL_REASON_CATALOGUES: catalogues,
    resolveOperationalReason: (
      act: string | null | undefined,
      code: string | null | undefined,
      note?: string | null,
    ) => actual.resolveOperationalReason(act, code, note, catalogues),
  };
});

const addr = {
  country: "USA",
  state: "CA",
  city: "LA",
  street: "Main",
  buildingNumber: "1",
  postCode: "90001",
};

describe("finalizeOrdersBillingStatus reason enforcement", () => {
  let businessId: Types.ObjectId;
  let salesInstanceId: Types.ObjectId;
  let orderId: Types.ObjectId;
  let userId: Types.ObjectId;

  beforeEach(async () => {
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const business = await createTestBusiness({
      tradeName: `FE-${unique}`,
      legalName: `FE LLC ${unique}`,
      email: `fe-${unique}@x.com`,
      phoneNumber: "1111111115",
      taxNumber: `TAX-FE-${unique}`,
      currencyTrade: "USD",
      address: addr,
    });
    businessId = business._id;

    userId = new Types.ObjectId();
    await User.create({
      _id: userId,
      personalDetails: {
        firstName: "FE",
        lastName: "User",
        phoneNumber: "1111111116",
        birthDate: new Date("1990-01-01"),
        email: `user-${unique}@x.com`,
        username: `fe-${unique}`,
        password: "hashed-password",
        idType: "National ID",
        idNumber: `ID-${unique}`,
        nationality: "US",
        gender: "Other",
        address: {
          country: "USA",
          state: "CA",
          city: "LA",
          street: "Main",
          buildingNumber: "10",
          postCode: "90001",
        },
      },
      allUserRoles: ["Customer"],
    });

    const salesPoint = await SalesPoint.create({
      salesPointName: `FE-${unique}`,
      salesPointType: "table",
      businessId,
    });

    const dailyReferenceNumber = Number(String(Date.now()).slice(-8));
    await DailySalesReport.create({
      businessId,
      dailyReferenceNumber,
      isDailyReportOpen: true,
      timeCountdownToClose: Date.now() + 86400000,
    });

    const order = await Order.create({
      dailyReferenceNumber,
      billingStatus: "Open",
      orderStatus: "Sent",
      orderGrossPrice: 30,
      orderNetPrice: 30,
      orderCostPrice: 10,
      createdByUserId: userId,
      createdAsRole: "customer",
      salesInstanceId: new Types.ObjectId(),
      businessGoodId: new Types.ObjectId(),
      businessId,
    });

    const salesInstance = await SalesInstance.create({
      dailyReferenceNumber,
      salesPointId: salesPoint._id,
      guests: 1,
      salesInstanceStatus: "Occupied",
      openedByUserId: userId,
      openedAsRole: "customer",
      businessId,
      salesGroup: [{ orderCode: `FE-${unique}`, ordersIds: [order._id] }],
    });

    await Order.updateOne(
      { _id: order._id },
      { $set: { salesInstanceId: salesInstance._id } },
    );

    orderId = order._id;
    salesInstanceId = salesInstance._id;
  });

  const run = async (
    finalStatus: "Void" | "Invitation",
    reason: { code: string; note?: string },
  ) => {
    const session = await mongoose.startSession();
    session.startTransaction();
    try {
      const result = await finalizeOrdersBillingStatus(
        [orderId],
        salesInstanceId,
        finalStatus,
        reason,
        session,
      );
      if (result.ok) {
        await session.commitTransaction();
      } else {
        await session.abortTransaction();
      }
      return result;
    } finally {
      session.endSession();
    }
  };

  const readOrder = () =>
    Order.findById(orderId)
      .select("+billingReasonCode +billingReasonNote")
      .lean();

  const orderStaysOpen = async () => {
    const stored = await readOrder();
    expect(stored?.billingStatus).toBe("Open");
    expect(stored?.billingReasonCode).toBeUndefined();
    expect(stored?.billingReasonNote).toBeUndefined();
    return stored;
  };

  it("resolves a valid void code through the void catalogue and writes it", async () => {
    const result = await run("Void", { code: "wrongItem" });
    expect(result).toEqual({ ok: true });

    const stored = await readOrder();
    expect(stored?.billingStatus).toBe("Void");
    expect(stored?.billingReasonCode).toBe("wrongItem");
    expect(stored?.billingReasonNote).toBeUndefined();
  });

  it("clears a leftover billing note when the new reason has none", async () => {
    await Order.updateOne(
      { _id: orderId },
      {
        $set: {
          billingReasonCode: "other",
          billingReasonNote: "Earlier manual discount",
        },
      },
    );

    const result = await run("Void", { code: "wrongItem" });
    expect(result).toEqual({ ok: true });

    const stored = await readOrder();
    expect(stored?.billingStatus).toBe("Void");
    expect(stored?.billingReasonCode).toBe("wrongItem");
    expect(stored?.billingReasonNote).toBeUndefined();
  });

  it("resolves Other with a note and writes cleaned billing reason fields", async () => {
    const result = await run("Invitation", {
      code: "other",
      note: "  Manager discretion  ",
    });
    expect(result).toEqual({ ok: true });

    const stored = await readOrder();
    expect(stored?.billingStatus).toBe("Invitation");
    expect(stored?.billingReasonCode).toBe("other");
    expect(stored?.billingReasonNote).toBe("Manager discretion");
  });

  it("returns a failure and writes nothing when the code is missing", async () => {
    const result = await run("Void", { code: "" });
    expect(result).toEqual({
      ok: false,
      reason: "reason_rejected",
      detail: "Reason code is required",
    });
    await orderStaysOpen();
  });

  it("derives the act from finalStatus and rejects a void code under Invitation", async () => {
    const result = await run("Invitation", { code: "wrongItem" });
    expect(result).toEqual({
      ok: false,
      reason: "reason_rejected",
      detail: "Unknown reason code for this act",
    });
    await orderStaysOpen();
  });

  it("returns a failure and writes nothing for a code from the wrong catalogue", async () => {
    const result = await run("Void", { code: "guestRecovery" });
    expect(result).toEqual({
      ok: false,
      reason: "reason_rejected",
      detail: "Unknown reason code for this act",
    });
    await orderStaysOpen();
  });

  it("returns a failure and writes nothing for a retired code", async () => {
    const result = await run("Void", { code: "retiredVoidReason" });
    expect(result).toEqual({
      ok: false,
      reason: "reason_rejected",
      detail: "Reason code is retired",
    });
    await orderStaysOpen();
  });

  it("returns a failure and writes nothing when a named code is given a note", async () => {
    const result = await run("Void", {
      code: "wrongItem",
      note: "Kitchen rang it twice",
    });
    expect(result).toEqual({
      ok: false,
      reason: "reason_rejected",
      detail: "A note is only allowed with the Other reason code",
    });
    await orderStaysOpen();
  });
});
