/**
 * Phase 3.8 (#424) — derived Payment-backed daily report projection.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import mongoose, { Types } from "mongoose";

import { getTestApp, generateTestToken } from "../setup.ts";
import { testRequestHeaders } from "../helpers/idempotency.ts";
import {
  createTestBatch,
  createTestBusiness,
  createTestEmployeeMembership,
} from "../helpers/fixtures.ts";
import DailySalesReport from "../../src/models/dailySalesReport.ts";
import TabHandoverRequest from "../../src/models/tabHandoverRequest.ts";
import Order from "../../src/models/order.ts";
import Payment from "../../src/models/payment.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import SalesPoint from "../../src/models/salesPoint.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import User from "../../src/models/user.ts";
import { refreshDailySalesReport } from "../../src/dailySalesReports/refreshDailySalesReport.ts";
import type { IBaseDailySalesReportEntry } from "restaurant-pos-packages/interfaces/IDailySalesReport";
import type { IPaymentMethod } from "restaurant-pos-packages/interfaces/IPaymentMethod";

const addr = {
  country: "USA",
  state: "CA",
  city: "Los Angeles",
  street: "Main St",
  buildingNumber: "123",
  postCode: "90001",
};

async function makeActor(
  businessId: Types.ObjectId,
  role = "Manager",
  onDuty = true,
) {
  const unique = new Types.ObjectId().toString();
  const user = await User.create({
    personalDetails: {
      email: `${role}-${unique}@test.com`,
      firstName: "Test",
      lastName: role,
      username: `${role}-${unique}`,
    },
  });
  await createTestEmployeeMembership({
    businessId,
    userId: user._id,
    roles: [role],
    onDuty,
  });
  const auth = await generateTestToken({
    id: String(user._id),
    email: user.personalDetails.email,
    type: "user",
    role: "Customer",
  });
  return { userId: user._id, auth };
}

async function scaffold() {
  const business = await createTestBusiness({
    tradeName: `Projection-${new Types.ObjectId()}`,
    legalName: `Projection LLC ${new Types.ObjectId()}`,
    email: `projection-${new Types.ObjectId()}@test.com`,
    phoneNumber: "1234567890",
    taxNumber: `TAX-${new Types.ObjectId()}`,
    currencyTrade: "USD",
    address: addr,
    taxConfig: { Food: 10, Tip: 10 },
  });
  const businessId = business._id as Types.ObjectId;
  const point = await SalesPoint.create({
    businessId,
    salesPointName: "Table 1",
    salesPointType: "table",
    selfOrdering: false,
    qrCode: new Types.ObjectId().toString().padEnd(64, "a").slice(0, 64),
  });
  const good = await BusinessGood.create({
    businessId,
    name: "Burger",
    keyword: `burger-${new Types.ObjectId()}`,
    mainCategory: "Food",
    taxCategory: "Food",
    onMenu: true,
    available: true,
    sellingPrice: 80,
    costPrice: 20,
  });
  const alice = await makeActor(businessId, "Manager");
  const bob = await makeActor(businessId, "Manager");
  return { business, businessId, point, good, alice, bob };
}

describe("Derived Payment-backed daily report projection (#424)", () => {
  beforeEach(async () => {
    // reset memory DB between tests through clean app lifecycle
  });

  it("projects Payment-time money, order final-status figures, attribution, tax, discount, and commission", async () => {
    const { businessId, point, good, alice, bob } = await scaffold();
    const workDay = "2026-12-15";
    const dailyReferenceNumber = 20261215;

    const createdReport = await DailySalesReport.create({
      businessId,
      workDay,
      dailyReferenceNumber,
      isDailyReportOpen: true,
    });

    const openInstance = await SalesInstance.create({
      businessId,
      salesPointId: point._id,
      workDay,
      dailyReferenceNumber,
      guests: 2,
      salesInstanceStatus: "Occupied",
      openedByUserId: alice.userId,
      openedAsRole: "employee",
      responsibleByUserId: alice.userId,
    });
    const openBatch = await createTestBatch({
      businessId,
      salesInstanceId: openInstance._id,
      identificationCode: `OPEN-${new Types.ObjectId()}`,
      sentByUserId: alice.userId,
    });
    await Order.create({
      businessId,
      salesInstanceId: openInstance._id,
      businessGoodId: good._id,
      batchId: openBatch._id,
      dailyReferenceNumber,
      billingStatus: "Open",
      orderStatus: "Sent",
      orderGrossPrice: 100,
      orderNetPrice: 100,
      orderCostPrice: 30,
      createdByUserId: alice.userId,
      createdAsRole: "employee",
    });
    await Payment.create({
      businessId,
      salesInstanceId: openInstance._id,
      paymentMethodType: "Card",
      methodBranch: "Visa",
      amount: 40,
      tipAmount: 5,
      tipTaxAmount: 0.45,
      takenByUserId: bob.userId,
      takenByCapacity: "employee",
      takenAt: new Date("2030-01-01T00:00:00.000Z"),
      status: "settled",
    });

    const closedInstance = await SalesInstance.create({
      businessId,
      salesPointId: point._id,
      workDay,
      dailyReferenceNumber,
      guests: 2,
      salesInstanceStatus: "Closed",
      openedByUserId: alice.userId,
      openedAsRole: "employee",
      responsibleByUserId: alice.userId,
    });
    const closedBatch = await createTestBatch({
      businessId,
      salesInstanceId: closedInstance._id,
      identificationCode: `PAID-${new Types.ObjectId()}`,
      sentByUserId: alice.userId,
    });
    await Order.create({
      businessId,
      salesInstanceId: closedInstance._id,
      businessGoodId: good._id,
      batchId: closedBatch._id,
      dailyReferenceNumber,
      billingStatus: "Paid",
      orderStatus: "Sent",
      orderGrossPrice: 80,
      orderNetPrice: 72,
      orderCostPrice: 20,
      discountPercentage: 10,
      billingReasonCode: "guestRecovery",
      components: [
        { businessGoodId: good._id, sellingPrice: 80, taxCategory: "Food" },
      ],
      orderTaxAmount: 6.55,
      orderTaxBreakdown: [
        {
          category: "Food",
          ratePercent: 10,
          taxableAmount: 72,
          taxAmount: 6.55,
        },
      ],
      createdByUserId: alice.userId,
      createdAsRole: "employee",
    });
    await Order.create({
      businessId,
      salesInstanceId: closedInstance._id,
      businessGoodId: good._id,
      batchId: closedBatch._id,
      dailyReferenceNumber,
      billingStatus: "Void",
      orderStatus: "Sent",
      orderGrossPrice: 30,
      orderNetPrice: 30,
      orderCostPrice: 10,
      billingReasonCode: "wrongItem",
      createdByUserId: alice.userId,
      createdAsRole: "employee",
    });
    await Order.create({
      businessId,
      salesInstanceId: closedInstance._id,
      businessGoodId: good._id,
      batchId: closedBatch._id,
      dailyReferenceNumber,
      billingStatus: "Invitation",
      orderStatus: "Sent",
      orderGrossPrice: 15,
      orderNetPrice: 15,
      orderCostPrice: 5,
      billingReasonCode: "staffEmployeeMeal",
      createdByUserId: alice.userId,
      createdAsRole: "employee",
    });
    // A draft contributes nothing.
    await Order.create({
      businessId,
      salesInstanceId: closedInstance._id,
      businessGoodId: good._id,
      dailyReferenceNumber,
      billingStatus: "Open",
      orderStatus: "Draft",
      orderGrossPrice: 999,
      orderNetPrice: 999,
      orderCostPrice: 999,
      createdByUserId: alice.userId,
      createdAsRole: "employee",
    });
    await Payment.create({
      businessId,
      salesInstanceId: closedInstance._id,
      paymentMethodType: "Cash",
      methodBranch: "Cash",
      amount: 72,
      tipAmount: 10,
      tipTaxAmount: 1,
      takenByUserId: bob.userId,
      takenByCapacity: "employee",
      takenAt: new Date("2026-12-01T00:00:00.000Z"),
      status: "settled",
    });

    const app = await getTestApp();
    const refreshed = await app.inject({
      method: "PATCH",
      url: `/api/v1/dailySalesReports/${createdReport._id}/calculateBusinessReport`,
      headers: { authorization: alice.auth },
    });
    expect(refreshed.statusCode, refreshed.body).toBe(200);
    const report = await DailySalesReport.findOne({
      businessId,
      workDay,
    }).lean();

    expect(report?.dailyTotalSalesBeforeAdjustments).toBe(80);
    expect(report?.dailyNetPaidAmount).toBe(112);
    expect(report?.dailyTipsReceived).toBe(15);
    expect(report?.dailyCostOfGoodsSold).toBe(35);
    expect(report?.dailyProfit).toBe(77);
    expect(report?.dailyCustomersServed).toBe(4);
    expect(report?.dailyAverageCustomerExpenditure).toBe(28);
    expect(report?.dailyTotalVoidValue).toBe(30);
    expect(report?.dailyTotalInvitedValue).toBe(15);
    expect(report?.dailyTaxAmount).toBe(8);
    expect(report?.dailyTipTaxAmount).toBe(1.45);
    expect(report?.dailyTaxByCategory).toEqual([
      {
        category: "Food",
        ratePercent: 10,
        taxableAmount: 72,
        taxAmount: 6.55,
      },
      {
        category: "Tip",
        taxableAmount: 15,
        taxAmount: 1.45,
      },
    ]);
    expect(report?.dailyManualDiscountValue).toBe(8);
    expect(report?.dailyManualDiscountValueByReason).toEqual([
      { reasonCode: "guestRecovery", totalValue: 8 },
    ]);
    expect(report?.dailyPosSystemCommission).toBe(0.72);

    const aliceRow = report?.employeesDailySalesReport.find(
      (row: IBaseDailySalesReportEntry) => String(row.userId) === String(alice.userId),
    );
    const bobRow = report?.employeesDailySalesReport.find(
      (row: IBaseDailySalesReportEntry) => String(row.userId) === String(bob.userId),
    );
    expect(aliceRow).toMatchObject({
      totalSalesBeforeAdjustments: 80,
      totalNetPaidAmount: 0,
      totalTipsReceived: 0,
      totalCostOfGoodsSold: 35,
      totalCustomersServed: 4,
      totalTaxAmount: 6.55,
      totalManualDiscountValue: 8,
      totalVoidValue: 30,
      totalInvitedValue: 15,
      voidValueByReason: [{ reasonCode: "wrongItem", totalValue: 30 }],
      invitedValueByReason: [
        { reasonCode: "staffEmployeeMeal", totalValue: 15 },
      ],
    });
    expect(aliceRow?.soldGoods?.[0]).toMatchObject({ quantity: 1 });
    expect(bobRow).toMatchObject({
      totalSalesBeforeAdjustments: 0,
      totalNetPaidAmount: 112,
      totalTipsReceived: 15,
      totalTaxAmount: 1.45,
      totalCustomersServed: 0,
    });
    expect(
      bobRow?.employeePaymentMethods
        ?.map((m: IPaymentMethod) => `${m.paymentMethodType}:${m.methodBranch}:${m.methodSalesTotal}`)
        .sort(),
    ).toEqual(["Card:Visa:40", "Cash:Cash:72"]);
  });

  it("keeps stamped line tax on later refresh and leaves a closed report untouched", async () => {
    const { businessId, point, good, alice } = await scaffold();
    const workDay = "2026-12-16";
    const dailyReferenceNumber = 20261216;
    const createdReport = await DailySalesReport.create({
      businessId,
      workDay,
      dailyReferenceNumber,
      isDailyReportOpen: true,
    });
    const instance = await SalesInstance.create({
      businessId,
      salesPointId: point._id,
      workDay,
      dailyReferenceNumber,
      guests: 1,
      salesInstanceStatus: "Closed",
      openedAsRole: "employee",
      responsibleByUserId: alice.userId,
    });
    const batch = await createTestBatch({
      businessId,
      salesInstanceId: instance._id,
      identificationCode: `TAX-${new Types.ObjectId()}`,
      sentByUserId: alice.userId,
    });
    await Order.create({
      businessId,
      salesInstanceId: instance._id,
      businessGoodId: good._id,
      batchId: batch._id,
      dailyReferenceNumber,
      billingStatus: "Paid",
      orderStatus: "Sent",
      orderGrossPrice: 100,
      orderNetPrice: 100,
      orderCostPrice: 20,
      orderTaxAmount: 9.09,
      orderTaxBreakdown: [
        {
          category: "Food",
          ratePercent: 10,
          taxableAmount: 100,
          taxAmount: 9.09,
        },
      ],
      createdByUserId: alice.userId,
      createdAsRole: "employee",
    });
    await Payment.create({
      businessId,
      salesInstanceId: instance._id,
      paymentMethodType: "Cash",
      methodBranch: "Cash",
      amount: 100,
      takenByUserId: alice.userId,
      takenByCapacity: "employee",
      takenAt: new Date(),
      status: "settled",
    });

    const app = await getTestApp();
    const firstRefresh = await app.inject({
      method: "PATCH",
      url: `/api/v1/dailySalesReports/${createdReport._id}/calculateBusinessReport`,
      headers: { authorization: alice.auth },
    });
    expect(firstRefresh.statusCode, firstRefresh.body).toBe(200);
    let report = await DailySalesReport.findOne({ businessId, workDay }).lean();
    expect(report?.dailyTaxAmount).toBe(9.09);

    // A later tax-rate edit never recalculates the stamped snapshot.
    await BusinessGood.updateOne(
      { _id: good._id },
      { $set: { taxCategory: "Alcoholic drinks" } },
    );
    await DailySalesReport.updateOne(
      { _id: report!._id },
      { $set: { isDailyReportOpen: false } },
    );
    const closedAttempt = await app.inject({
      method: "PATCH",
      url: `/api/v1/dailySalesReports/${createdReport._id}/calculateBusinessReport`,
      headers: { authorization: alice.auth },
    });
    expect(closedAttempt.statusCode).toBe(409);
    report = await DailySalesReport.findOne({ businessId, workDay }).lean();
    expect(report?.dailyTaxAmount).toBe(9.09);
    expect(report?.dailyTaxByCategory).toEqual([
      {
        category: "Food",
        ratePercent: 10,
        taxableAmount: 100,
        taxAmount: 9.09,
      },
    ]);
  });

  it("refreshes inside a transaction and rolls the stored projection back with it", async () => {
    const { businessId, point, good, alice } = await scaffold();
    const workDay = "2026-12-17";
    const dailyReferenceNumber = 20261217;
    await DailySalesReport.create({
      businessId,
      workDay,
      dailyReferenceNumber,
      isDailyReportOpen: true,
    });
    const instance = await SalesInstance.create({
      businessId,
      salesPointId: point._id,
      workDay,
      dailyReferenceNumber,
      guests: 1,
      salesInstanceStatus: "Occupied",
      openedAsRole: "employee",
      responsibleByUserId: alice.userId,
    });
    await refreshDailySalesReport({ businessId, workDay });
    expect(
      (await DailySalesReport.findOne({ businessId, workDay }).lean())
        ?.dailyNetPaidAmount,
    ).toBe(0);

    const session = await mongoose.startSession();
    session.startTransaction();
    try {
      await Payment.create(
        [
          {
            businessId,
            salesInstanceId: instance._id,
            paymentMethodType: "Cash",
            methodBranch: "Cash",
            amount: 25,
            takenByUserId: alice.userId,
            takenByCapacity: "employee",
            takenAt: new Date(),
            status: "settled",
          },
        ],
        { session },
      );
      const refreshed = await refreshDailySalesReport({
        businessId,
        workDay,
        session,
      });
      expect(refreshed.refreshed).toBe(true);
      const inside = await DailySalesReport.findOne({ businessId, workDay })
        .session(session)
        .lean();
      expect(inside?.dailyNetPaidAmount).toBe(25);
      await session.abortTransaction();
    } finally {
      session.endSession();
    }

    const after = await DailySalesReport.findOne({ businessId, workDay }).lean();
    expect(after?.dailyNetPaidAmount).toBe(0);
    expect(await Payment.countDocuments({ salesInstanceId: instance._id })).toBe(0);
  });

  it("updates the stored report from an HTTP partial payment through closing payment", async () => {
    const { businessId, point, good, alice, bob } = await scaffold();
    const workDay = "2026-12-18";
    const dailyReferenceNumber = 20261218;
    const instance = await SalesInstance.create({
      businessId,
      salesPointId: point._id,
      workDay,
      dailyReferenceNumber,
      guests: 2,
      salesInstanceStatus: "Occupied",
      openedByUserId: alice.userId,
      openedAsRole: "employee",
      responsibleByUserId: alice.userId,
    });
    const batch = await createTestBatch({
      businessId,
      salesInstanceId: instance._id,
      identificationCode: `HTTP-${new Types.ObjectId()}`,
      sentByUserId: alice.userId,
    });
    await Order.create({
      businessId,
      salesInstanceId: instance._id,
      businessGoodId: good._id,
      batchId: batch._id,
      dailyReferenceNumber,
      billingStatus: "Open",
      orderStatus: "Sent",
      orderGrossPrice: 20,
      orderNetPrice: 20,
      orderCostPrice: 5,
      createdByUserId: alice.userId,
      createdAsRole: "employee",
    });
    await DailySalesReport.create({
      businessId,
      workDay,
      dailyReferenceNumber,
      isDailyReportOpen: true,
    });

    const app = await getTestApp();
    const partial = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: testRequestHeaders("POST", bob.auth),
      payload: {
        salesInstanceId: instance._id.toString(),
        paymentMethodType: "Cash",
        methodBranch: "Cash",
        amount: 5,
      },
    });
    expect(partial.statusCode, partial.body).toBe(201);

    let report = await DailySalesReport.findOne({ businessId, workDay }).lean();
    expect(report?.dailyNetPaidAmount).toBe(5);
    expect(report?.dailyTotalSalesBeforeAdjustments).toBe(0);
    expect(report?.dailyTaxAmount).toBe(0);
    const partialAlice = report?.employeesDailySalesReport.find(
      (row: IBaseDailySalesReportEntry) => String(row.userId) === String(alice.userId),
    );
    const partialBob = report?.employeesDailySalesReport.find(
      (row: IBaseDailySalesReportEntry) => String(row.userId) === String(bob.userId),
    );
    expect(partialBob?.totalNetPaidAmount).toBe(5);
    expect(partialAlice?.totalSalesBeforeAdjustments).toBe(0);

    const closing = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: testRequestHeaders("POST", alice.auth),
      payload: {
        salesInstanceId: instance._id.toString(),
        paymentMethodType: "Card",
        methodBranch: "Visa",
        amount: 15,
      },
    });
    expect(closing.statusCode, closing.body).toBe(201);

    report = await DailySalesReport.findOne({ businessId, workDay }).lean();
    expect(report?.dailyNetPaidAmount).toBe(20);
    expect(report?.dailyTotalSalesBeforeAdjustments).toBe(20);
    expect(report?.dailyCostOfGoodsSold).toBe(5);
    expect(report?.dailyProfit).toBe(15);
    expect(report?.dailyCustomersServed).toBe(2);
    expect(report?.dailyTaxAmount).toBeGreaterThan(0);

    const read = await app.inject({
      method: "GET",
      url: `/api/v1/dailySalesReports/${report!._id}`,
      headers: { authorization: alice.auth },
    });
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json()).toMatchObject({
      workDay,
      dailyNetPaidAmount: 20,
      dailyTotalSalesBeforeAdjustments: 20,
      dailyProfit: 15,
      dailyPosSystemCommission: 0.2,
    });
    expect(read.json().businessPaymentMethods).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          paymentMethodType: "Cash",
          methodBranch: "Cash",
          methodSalesTotal: 5,
        }),
        expect.objectContaining({
          paymentMethodType: "Card",
          methodBranch: "Visa",
          methodSalesTotal: 15,
        }),
      ]),
    );
    type ReadEmployeeRow = Omit<IBaseDailySalesReportEntry, "userId"> & {
      userId: Types.ObjectId | { _id?: Types.ObjectId };
    };
    const readRows = read.json()
      .employeesDailySalesReport as ReadEmployeeRow[];
    const readAlice = readRows.find(
      (row) =>
        String(row.userId && "_id" in row.userId ? row.userId._id : row.userId) ===
        String(alice.userId),
    );
    const readBob = readRows.find(
      (row) =>
        String(row.userId && "_id" in row.userId ? row.userId._id : row.userId) ===
        String(bob.userId),
    );
    expect(readBob?.totalNetPaidAmount).toBe(5);
    expect(readAlice?.totalSalesBeforeAdjustments).toBe(20);
    expect(readAlice?.totalCostOfGoodsSold).toBe(5);
    expect(readAlice?.totalCustomersServed).toBe(2);

    const close = await app.inject({
      method: "PATCH",
      url: `/api/v1/dailySalesReports/${report!._id}/close`,
      headers: testRequestHeaders("PATCH", alice.auth),
    });
    expect(close.statusCode, close.body).toBe(200);
    const closedReport = await DailySalesReport.findById(report!._id).lean();
    expect(closedReport?.isDailyReportOpen).toBe(false);
    expect(closedReport?.dailyNetPaidAmount).toBe(20);
    expect(closedReport?.dailyPosSystemCommission).toBe(0.2);
  });

  it("moves covers on handover acceptance and refreshes guest edits", async () => {
    const { businessId, point, alice, bob } = await scaffold();
    const workDay = "2026-12-20";
    const dailyReferenceNumber = 20261220;
    const report = await DailySalesReport.create({
      businessId,
      workDay,
      dailyReferenceNumber,
      isDailyReportOpen: true,
    });
    const instance = await SalesInstance.create({
      businessId,
      salesPointId: point._id,
      workDay,
      dailyReferenceNumber,
      guests: 2,
      salesInstanceStatus: "Occupied",
      openedByUserId: alice.userId,
      openedAsRole: "employee",
      responsibleByUserId: alice.userId,
    });
    const app = await getTestApp();
    const initial = await app.inject({
      method: "PATCH",
      url: `/api/v1/dailySalesReports/${report._id}/calculateBusinessReport`,
      headers: { authorization: alice.auth },
    });
    expect(initial.statusCode, initial.body).toBe(200);
    let stored = await DailySalesReport.findById(report._id).lean();
    expect(stored?.dailyCustomersServed).toBe(2);
    expect(
      stored?.employeesDailySalesReport.map(
        (row: IBaseDailySalesReportEntry) => ({
        userId: String(row.userId),
        covers: row.totalCustomersServed,
        }),
      ),
    ).toEqual([{ userId: String(alice.userId), covers: 2 }]);

    await TabHandoverRequest.create({
      salesInstanceId: instance._id,
      businessId,
      requesterUserId: bob.userId,
      responsibleByUserId: alice.userId,
      status: "pending",
    });
    const accepted = await app.inject({
      method: "POST",
      url: `/api/v1/salesInstances/${instance._id}/handover/accept`,
      headers: testRequestHeaders("POST", alice.auth),
    });
    expect(accepted.statusCode, accepted.body).toBe(200);
    stored = await DailySalesReport.findById(report._id).lean();
    expect(
      stored?.employeesDailySalesReport.map(
        (row: IBaseDailySalesReportEntry) => ({
        userId: String(row.userId),
        covers: row.totalCustomersServed,
        }),
      ),
    ).toEqual([{ userId: String(bob.userId), covers: 2 }]);

    const patched = await app.inject({
      method: "PATCH",
      url: `/api/v1/salesInstances/${instance._id}`,
      headers: { authorization: bob.auth },
      payload: { guests: 4 },
    });
    expect(patched.statusCode, patched.body).toBe(200);
    stored = await DailySalesReport.findById(report._id).lean();
    expect(stored?.dailyCustomersServed).toBe(4);
    expect(stored?.employeesDailySalesReport[0]?.totalCustomersServed).toBe(4);
  });

  it("builds an empty projection without fabricating activity dimensions", async () => {
    const { businessId, alice } = await scaffold();
    const report = await DailySalesReport.create({
      businessId,
      workDay: "2026-12-19",
      dailyReferenceNumber: 20261219,
      isDailyReportOpen: true,
    });
    const app = await getTestApp();
    const response = await app.inject({
      method: "PATCH",
      url: `/api/v1/dailySalesReports/${report._id}/calculateBusinessReport`,
      headers: { authorization: alice.auth },
    });
    expect(response.statusCode, response.body).toBe(200);
    const projection = await DailySalesReport.findById(report._id).lean();
    expect(projection?.employeesDailySalesReport).toEqual([]);
    expect(projection?.dailyNetPaidAmount).toBe(0);
    expect(projection?.dailyTaxByCategory).toBeUndefined();
    expect(projection?.dailyManualDiscountValueByReason).toBeUndefined();
  });
});
