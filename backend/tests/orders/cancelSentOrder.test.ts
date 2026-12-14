/**
 * cancelSentOrder — a manager removes one sent order.
 *
 * Stock the send moved is restored exactly once, the line leaves the bill,
 * and the order document is hard-deleted. A draft is not a cancellation.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import mongoose, { Types } from "mongoose";

import cancelSentOrder from "../../src/orders/cancelOrders.ts";
import Batch from "../../src/models/batch.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import DailySalesReport from "../../src/models/dailySalesReport.ts";
import Order from "../../src/models/order.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import { createBatchSendContext, createTestEmployeeMembership } from "../helpers/fixtures.ts";
import User from "../../src/models/user.ts";

vi.mock("../../src/inventories/updateDynamicCountSupplierGood.ts", () => ({
  default: vi.fn(async () => true as const),
}));
import updateDynamicCountSupplierGood from "../../src/inventories/updateDynamicCountSupplierGood.ts";

const stockMoveMock = vi.mocked(updateDynamicCountSupplierGood);

describe("cancelSentOrder", () => {
  let businessId: Types.ObjectId;
  let salesInstanceId: Types.ObjectId;
  let businessGoodId: Types.ObjectId;
  let addOnId: Types.ObjectId;

  beforeEach(async () => {
    stockMoveMock.mockClear();
    const ctx = await createBatchSendContext();
    businessId = ctx.businessId;
    salesInstanceId = ctx.salesInstanceId;
    businessGoodId = ctx.businessGoodId;

    const addOn = await BusinessGood.create({
      businessId,
      name: "Extra Cheese",
      keyword: "cheese",
      mainCategory: "Food",
      onMenu: true,
      available: true,
      sellingPrice: 1.5,
      costPrice: 0.5,
    });
    addOnId = addOn._id;
  });

  const run = async (orderId: Types.ObjectId) => {
    const session = await mongoose.startSession();
    try {
      return await cancelSentOrder({ orderId, session });
    } finally {
      session.endSession();
    }
  };

  it("restores stock exactly once and hard-deletes the sent order", async () => {
    const batch = await Batch.create({
      identificationCode: "1412Mon1001",
      businessId,
      salesInstanceId,
      sentAt: new Date("2026-12-14T12:00:00Z"),
      slices: [{ fulfilmentStatus: "Sent", setAt: new Date("2026-12-14T12:00:00Z") }],
    });
    const order = await Order.create({
      businessId,
      salesInstanceId,
      businessGoodId,
      addOns: [addOnId],
      batchId: batch._id,
      dailyReferenceNumber: 1,
      billingStatus: "Open",
      orderStatus: "Sent",
      orderGrossPrice: 14.49,
      orderNetPrice: 14.49,
      orderCostPrice: 4.5,
    });
    await SalesInstance.updateOne(
      { _id: salesInstanceId },
      {
        $set: {
          salesGroup: [{ orderCode: "1412Mon1001", ordersIds: [order._id] }],
        },
      },
    );

    const result = await run(order._id);

    expect(result).toEqual({ ok: true });
    expect(stockMoveMock).toHaveBeenCalledTimes(1);
    const [goodsIds, direction] = stockMoveMock.mock.calls[0];
    expect(direction).toBe("add");
    expect((goodsIds as Types.ObjectId[]).map(String).sort()).toEqual(
      [String(businessGoodId), String(addOnId)].sort(),
    );

    const erased = await Order.findById(order._id)
      .setOptions({ includeDeleted: true })
      .lean();
    expect(erased).toBeNull();

    const sitting = await SalesInstance.findById(salesInstanceId).lean();
    expect(sitting?.salesGroup ?? []).toEqual([]);

    const keptBatch = await Batch.findById(batch._id).lean();
    expect(keptBatch?.identificationCode).toBe("1412Mon1001");

    stockMoveMock.mockClear();
    expect(await run(order._id)).toEqual({ ok: false, reason: "not_found" });
    expect(stockMoveMock).not.toHaveBeenCalled();
  });

  it("cancels a legacy committed status and a void the same way as a sent order", async () => {
    const done = await Order.create({
      businessId,
      salesInstanceId,
      businessGoodId,
      dailyReferenceNumber: 1,
      billingStatus: "Open",
      orderStatus: "Done",
      orderGrossPrice: 12.99,
      orderNetPrice: 12.99,
      orderCostPrice: 4,
    });
    expect(await run(done._id)).toEqual({ ok: true });
    expect(stockMoveMock).toHaveBeenCalledTimes(1);
    expect(
      await Order.findById(done._id).setOptions({ includeDeleted: true }).lean(),
    ).toBeNull();

    stockMoveMock.mockClear();
    const userId = new Types.ObjectId();
    await DailySalesReport.create({
      businessId,
      dailyReferenceNumber: 1,
      isDailyReportOpen: true,
      timeCountdownToClose: Date.now() + 86_400_000,
      employeesDailySalesReport: [
        {
          userId,
          totalVoidValue: 14.49,
          totalCostOfGoodsSold: 4.5,
          voidedGoods: [
            {
              businessGoodId,
              quantity: 1,
              totalPrice: 14.49,
              totalCostPrice: 4.5,
            },
          ],
          voidValueByReason: [{ reasonCode: "wrongItem", totalValue: 14.49 }],
        },
      ],
    });
    const voided = await Order.create({
      businessId,
      salesInstanceId,
      businessGoodId,
      createdByUserId: userId,
      dailyReferenceNumber: 1,
      billingStatus: "Void",
      billingReasonCode: "wrongItem",
      orderStatus: "Sent",
      orderGrossPrice: 14.49,
      orderNetPrice: 14.49,
      orderCostPrice: 4.5,
    });

    expect(await run(voided._id)).toEqual({ ok: true });
    expect(stockMoveMock).toHaveBeenCalledTimes(1);
    const report = await DailySalesReport.findOne({
      businessId,
      dailyReferenceNumber: 1,
    }).lean();
    const bucket = report?.employeesDailySalesReport?.[0];
    expect(bucket?.totalVoidValue).toBe(0);
    expect(bucket?.totalCostOfGoodsSold).toBe(0);
    expect(bucket?.voidedGoods ?? []).toEqual([]);
    expect(bucket?.voidValueByReason ?? []).toEqual([]);
  });

  it("refuses a draft and restores no stock", async () => {
    const draft = await Order.create({
      businessId,
      salesInstanceId,
      businessGoodId,
      dailyReferenceNumber: 1,
      billingStatus: "Open",
      orderStatus: "Draft",
      orderGrossPrice: 12.99,
      orderNetPrice: 12.99,
      orderCostPrice: 4,
    });

    expect(await run(draft._id)).toEqual({ ok: false, reason: "not_sent" });
    expect(stockMoveMock).not.toHaveBeenCalled();
    expect(await Order.findById(draft._id).lean()).not.toBeNull();
  });

  it("refuses a settled order while the work day is closed and restores no stock", async () => {
    await DailySalesReport.create({
      businessId,
      dailyReferenceNumber: 1,
      isDailyReportOpen: false,
      previouslyClosed: true,
      timeCountdownToClose: Date.now() + 86_400_000,
      employeesDailySalesReport: [
        {
          userId: new Types.ObjectId(),
          totalSalesBeforeAdjustments: 14.49,
          totalNetPaidAmount: 14.49,
          totalCostOfGoodsSold: 4.5,
        },
      ],
    });
    const order = await Order.create({
      businessId,
      salesInstanceId,
      businessGoodId,
      dailyReferenceNumber: 1,
      billingStatus: "Paid",
      orderStatus: "Sent",
      orderGrossPrice: 14.49,
      orderNetPrice: 14.49,
      orderCostPrice: 4.5,
    });

    expect(await run(order._id)).toEqual({ ok: false, reason: "day_closed" });
    expect(stockMoveMock).not.toHaveBeenCalled();
    expect(await Order.findById(order._id).lean()).not.toBeNull();
    const report = await DailySalesReport.findOne({ businessId, dailyReferenceNumber: 1 }).lean();
    expect(report?.employeesDailySalesReport?.[0]?.totalNetPaidAmount).toBe(14.49);
  });

  it("removes a settled order from the report when the day is open", async () => {
    const user = await User.create({
      personalDetails: {
        email: `actor-${Date.now()}@test.com`,
        password: "hashedpassword",
        firstName: "Ada",
        lastName: "Actor",
        phoneNumber: "1234567890",
        birthDate: new Date("1990-01-01"),
        gender: "Woman",
        nationality: "USA",
        address: {
          country: "USA",
          state: "CA",
          city: "LA",
          street: "Main",
          buildingNumber: "1",
          postCode: "90001",
        },
        idNumber: `ID-${Date.now()}`,
        idType: "Passport",
        username: `actor-${Date.now()}`,
      },
      allUserRoles: ["Customer"],
    });
    await createTestEmployeeMembership({
      businessId,
      userId: user._id,
      roles: ["Manager"],
      onDuty: true,
    });
    await DailySalesReport.create({
      businessId,
      dailyReferenceNumber: 1,
      isDailyReportOpen: true,
      timeCountdownToClose: Date.now() + 86_400_000,
      employeesDailySalesReport: [
        {
          userId: user._id,
          totalSalesBeforeAdjustments: 14.49,
          totalNetPaidAmount: 14.49,
          totalTipsReceived: 2,
          totalCostOfGoodsSold: 4.5,
          soldGoods: [
            {
              businessGoodId,
              quantity: 1,
              totalPrice: 14.49,
              totalCostPrice: 4.5,
            },
          ],
          employeePaymentMethods: [
            {
              paymentMethodType: "Card",
              methodBranch: "Visa",
              methodSalesTotal: 14.49,
            },
          ],
        },
      ],
    });
    const order = await Order.create({
      businessId,
      salesInstanceId,
      businessGoodId,
      createdByUserId: user._id,
      dailyReferenceNumber: 1,
      billingStatus: "Paid",
      orderStatus: "Sent",
      orderGrossPrice: 14.49,
      orderNetPrice: 14.49,
      orderCostPrice: 4.5,
      orderTips: 2,
      paymentMethod: [
        {
          paymentMethodType: "Card",
          methodBranch: "Visa",
          methodSalesTotal: 14.49,
        },
      ],
    });

    expect(await run(order._id)).toEqual({ ok: true });
    expect(stockMoveMock).toHaveBeenCalledTimes(1);

    const report = await DailySalesReport.findOne({
      businessId,
      dailyReferenceNumber: 1,
    }).lean();
    const bucket = report?.employeesDailySalesReport?.[0];
    expect(bucket?.totalSalesBeforeAdjustments).toBe(0);
    expect(bucket?.totalNetPaidAmount).toBe(0);
    expect(bucket?.totalTipsReceived).toBe(0);
    expect(bucket?.totalCostOfGoodsSold).toBe(0);
    expect(bucket?.soldGoods ?? []).toEqual([]);
    expect(bucket?.employeePaymentMethods ?? []).toEqual([]);
    expect(bucket?.totalVoidValue ?? 0).toBe(0);
    expect(await Order.findById(order._id).setOptions({ includeDeleted: true }).lean()).toBeNull();
  });

  it("removes a settled order from the employee report after the creator clocks out", async () => {
    const user = await User.create({
      personalDetails: {
        email: `offduty-${Date.now()}@test.com`,
        password: "hashedpassword",
        firstName: "Off",
        lastName: "Duty",
        phoneNumber: "1234567890",
        birthDate: new Date("1990-01-01"),
        gender: "Woman",
        nationality: "USA",
        address: {
          country: "USA",
          state: "CA",
          city: "LA",
          street: "Main",
          buildingNumber: "1",
          postCode: "90001",
        },
        idNumber: `ID-OFF-${Date.now()}`,
        idType: "Passport",
        username: `offduty-${Date.now()}`,
      },
      allUserRoles: ["Customer"],
    });
    await createTestEmployeeMembership({
      businessId,
      userId: user._id,
      roles: ["Waiter"],
      onDuty: false,
    });
    await DailySalesReport.create({
      businessId,
      dailyReferenceNumber: 1,
      isDailyReportOpen: true,
      timeCountdownToClose: Date.now() + 86_400_000,
      employeesDailySalesReport: [
        {
          userId: user._id,
          totalSalesBeforeAdjustments: 14.49,
          totalNetPaidAmount: 14.49,
          totalCostOfGoodsSold: 4.5,
        },
      ],
    });
    const order = await Order.create({
      businessId,
      salesInstanceId,
      businessGoodId,
      createdByUserId: user._id,
      dailyReferenceNumber: 1,
      billingStatus: "Paid",
      orderStatus: "Sent",
      orderGrossPrice: 14.49,
      orderNetPrice: 14.49,
      orderCostPrice: 4.5,
    });

    expect(await run(order._id)).toEqual({ ok: true });

    const report = await DailySalesReport.findOne({
      businessId,
      dailyReferenceNumber: 1,
    }).lean();
    expect(report?.employeesDailySalesReport?.[0]?.totalNetPaidAmount).toBe(0);
    expect(report?.employeesDailySalesReport?.[0]?.totalSalesBeforeAdjustments).toBe(0);
    expect(report?.employeesDailySalesReport?.[0]?.totalCostOfGoodsSold).toBe(0);
    expect(report?.selfOrderingSalesReport ?? []).toEqual([]);
  });
});
