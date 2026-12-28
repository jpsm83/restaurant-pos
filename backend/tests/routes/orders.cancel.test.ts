/**
 * DELETE /orders/:orderId for a sent order — manager cancel.
 *
 * Distinct from removing a draft: stock is restored, the line leaves the bill
 * and the daily report, and the order is hard-deleted. No reason is required.
 * A settled order stays final until the work day is reopened.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { Types } from "mongoose";
import { getTestApp, generateTestToken, resetTestApp } from "../setup.ts";
import { injectWithRouteAuth } from "../helpers/auth.ts";
import { markAttemptInFlight, testRequestHeaders } from "../helpers/idempotency.ts";
import {
  createTestBusiness,
  createTestEmployeeMembership,
  createTestOwnerCompany,
} from "../helpers/fixtures.ts";
import Order from "../../src/models/order.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import SalesPoint from "../../src/models/salesPoint.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import DailySalesReport from "../../src/models/dailySalesReport.ts";
import Inventory from "../../src/models/inventory.ts";
import Supplier from "../../src/models/supplier.ts";
import SupplierGood from "../../src/models/supplierGood.ts";
import User from "../../src/models/user.ts";

const addr = {
  country: "USA",
  state: "CA",
  city: "LA",
  street: "Main",
  buildingNumber: "1",
  postCode: "90001",
};

const DAILY_REFERENCE = 20261214;

function expectProblem(
  response: {
    statusCode: number;
    headers: Record<string, unknown>;
    json: () => { type?: string; status?: number; detail?: string };
  },
  status: number,
  typeSlug: string,
) {
  expect(response.statusCode).toBe(status);
  expect(String(response.headers["content-type"])).toContain(
    "application/problem+json",
  );
  const body = response.json();
  expect(body.type).toBe(`https://restaurant-pos.app/errors/${typeSlug}`);
  expect(body.status).toBe(status);
  return body;
}

async function createActor(label: string) {
  const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const user = await User.create({
    personalDetails: {
      email: `${label}-${unique}@test.com`,
      password: "hashedpassword",
      firstName: label,
      lastName: "Actor",
      phoneNumber: "1234567890",
      birthDate: new Date("1990-01-01"),
      gender: "Man",
      nationality: "USA",
      address: addr,
      idNumber: `ID-${unique}`,
      idType: "Passport",
      username: `${label}-${unique}`,
    },
    allUserRoles: ["Customer"],
  });
  const authorization = await generateTestToken({
    id: String(user._id),
    email: user.personalDetails.email,
    type: "user",
    role: "Customer",
  });
  return { user, authorization };
}

describe("DELETE /api/v1/orders/:orderId (cancel a sent order)", () => {
  let businessId: Types.ObjectId;
  let orderId: Types.ObjectId;
  let salesInstanceId: Types.ObjectId;
  let inventoryId: Types.ObjectId;
  let managerAuth: string;
  let managerUserId: Types.ObjectId;
  let ownerAuth: string;
  let employeeAuth: string;

  beforeEach(async () => {
    await resetTestApp();
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const ownerBundle = await createTestOwnerCompany();
    ownerAuth = await generateTestToken({
      id: String(ownerBundle.user._id),
      email: ownerBundle.user.personalDetails.email,
      type: "user",
      role: "Customer",
    });
    const business = await createTestBusiness({
      companyId: ownerBundle.company._id,
      tradeName: `Cancel-${unique}`,
      legalName: `Cancel LLC ${unique}`,
      email: `cancel-${unique}@restaurant.com`,
      phoneNumber: "1234567890",
      taxNumber: `TAX-CANCEL-${unique}`,
      currencyTrade: "USD",
      address: addr,
    });
    businessId = business._id;

    const supplier = await Supplier.create({
      businessId,
      tradeName: "Mill",
      legalName: "Mill LLC",
      email: `mill-${unique}@test.com`,
      phoneNumber: "9999999999",
      taxNumber: `SUP-${unique}`,
      currentlyInUse: true,
      address: addr,
    });
    const supplierGood = await SupplierGood.create({
      businessId,
      supplierId: supplier._id,
      name: "Flour",
      keyword: "flour",
      mainCategory: "Food",
      currentlyInUse: true,
      measurementUnit: "kg",
      pricePerMeasurementUnit: 3,
      parLevel: 10,
    });
    const inventory = await Inventory.create({
      businessId,
      setFinalCount: false,
      inventoryGoods: [
        {
          supplierGoodId: supplierGood._id,
          // Send already took the recipe's 2 kg; cancel puts them back.
          dynamicSystemCount: 8,
          monthlyCounts: [],
        },
      ],
    });
    inventoryId = inventory._id;

    const businessGood = await BusinessGood.create({
      businessId,
      name: "Burger",
      keyword: "burger",
      mainCategory: "Food",
      onMenu: true,
      available: true,
      sellingPrice: 18,
      costPrice: 4,
      ingredients: [
        {
          supplierGoodId: supplierGood._id,
          measurementUnit: "kg",
          requiredQuantity: 2,
        },
      ],
    });

    const salesPoint = await SalesPoint.create({
      businessId,
      salesPointName: "Table 4",
      salesPointType: "table",
    });

    const manager = await createActor("manager");
    await createTestEmployeeMembership({
      businessId,
      userId: manager.user._id,
      roles: ["Manager"],
      onDuty: true,
    });
    managerAuth = manager.authorization;
    managerUserId = manager.user._id;

    const employee = await createActor("employee");
    await createTestEmployeeMembership({
      businessId,
      userId: employee.user._id,
      roles: ["Waiter"],
    });
    employeeAuth = employee.authorization;

    const order = await Order.create({
      businessId,
      businessGoodId: businessGood._id,
      salesInstanceId: new Types.ObjectId(),
      createdByUserId: manager.user._id,
      dailyReferenceNumber: DAILY_REFERENCE,
      billingStatus: "Open",
      orderStatus: "Sent",
      orderGrossPrice: 18,
      orderNetPrice: 18,
      orderCostPrice: 4,
    });
    orderId = order._id;
    salesInstanceId = order.salesInstanceId as Types.ObjectId;

    await SalesInstance.create({
      _id: salesInstanceId,
      businessId,
      salesPointId: salesPoint._id,
      dailyReferenceNumber: DAILY_REFERENCE,
      guests: 2,
      salesInstanceStatus: "Occupied",
    });

    await DailySalesReport.create({
      businessId,
      dailyReferenceNumber: DAILY_REFERENCE,
      isDailyReportOpen: true,
      timeCountdownToClose: Date.now() + 86_400_000,
    });
  });

  const cancel = (
    app: Awaited<ReturnType<typeof getTestApp>>,
    authorization: string,
    id: Types.ObjectId = orderId,
    idempotencyKey?: string,
  ) =>
    injectWithRouteAuth(app, {
      method: "DELETE",
      url: `/api/v1/orders/${id}`,
      headers: testRequestHeaders("DELETE", authorization, idempotencyKey),
    });

  it("cancels a sent order, restores stock, and removes it from the bill", async () => {
    const app = await getTestApp();
    const response = await cancel(app, managerAuth);

    expect(response.statusCode, response.body).toBe(204);
    expect(response.body).toBe("");

    const erased = await Order.findById(orderId)
      .setOptions({ includeDeleted: true })
      .lean();
    expect(erased).toBeNull();

    const missing = await injectWithRouteAuth(app, {
      method: "GET",
      url: `/api/v1/orders/${orderId}`,
      headers: { authorization: managerAuth },
    });
    expect(missing.statusCode).toBe(404);

    const inventory = await Inventory.findById(inventoryId).lean();
    expect(inventory?.inventoryGoods?.[0]?.dynamicSystemCount).toBe(10);

    const report = await DailySalesReport.findOne({
      businessId,
      dailyReferenceNumber: DAILY_REFERENCE,
    }).lean();
    expect(report?.employeesDailySalesReport ?? []).toEqual([]);
    expect(report?.edited).not.toBe(true);
  });

  it("removes a draft without restoring stock, and refuses an employee from cancelling a sent order", async () => {
    const app = await getTestApp();
    const draft = await Order.create({
      businessId,
      businessGoodId: (await Order.findById(orderId).lean())?.businessGoodId,
      salesInstanceId,
      dailyReferenceNumber: DAILY_REFERENCE,
      billingStatus: "Open",
      orderStatus: "Draft",
      orderGrossPrice: 18,
      orderNetPrice: 18,
      orderCostPrice: 4,
    });

    const removed = await cancel(app, employeeAuth, draft._id);
    expect(removed.statusCode, removed.body).toBe(204);
    expect(removed.body).toBe("");

    const refused = await cancel(app, employeeAuth);
    const body = expectProblem(refused, 403, "forbidden");
    expect(body.detail).toBe("Forbidden");

    expect(await Order.findById(orderId).lean()).not.toBeNull();
    const inventory = await Inventory.findById(inventoryId).lean();
    expect(inventory?.inventoryGoods?.[0]?.dynamicSystemCount).toBe(8);
  });

  it("refuses a supervisor, a customer, and a manager of another venue", async () => {
    const app = await getTestApp();
    const supervisor = await createActor("supervisor");
    await createTestEmployeeMembership({
      businessId,
      userId: supervisor.user._id,
      roles: ["Supervisor"],
    });
    const customer = await createActor("customer");

    const other = await createTestBusiness({
      tradeName: "Other venue",
      legalName: "Other LLC",
      email: `other-${Date.now()}@restaurant.com`,
      phoneNumber: "1234567890",
      taxNumber: `TAX-OTHER-${Date.now()}`,
      currencyTrade: "USD",
      address: addr,
    });
    const outsider = await createActor("outsider");
    await createTestEmployeeMembership({
      businessId: other._id,
      userId: outsider.user._id,
      roles: ["Manager"],
    });

    for (const authorization of [
      supervisor.authorization,
      customer.authorization,
      outsider.authorization,
    ]) {
      const response = await cancel(app, authorization);
      expectProblem(response, 403, "forbidden");
    }

    expect(await Order.findById(orderId).lean()).not.toBeNull();
    const inventory = await Inventory.findById(inventoryId).lean();
    expect(inventory?.inventoryGoods?.[0]?.dynamicSystemCount).toBe(8);
  });

  it("lets an Owner cancel a sent order", async () => {
    const app = await getTestApp();
    const response = await cancel(app, ownerAuth);
    expect(response.statusCode, response.body).toBe(204);
    expect(
      await Order.findById(orderId).setOptions({ includeDeleted: true }).lean(),
    ).toBeNull();
  });

  it("refuses a settled order while the work day is closed", async () => {
    const app = await getTestApp();
    await Order.updateOne({ _id: orderId }, { $set: { billingStatus: "Paid" } });
    await DailySalesReport.updateOne(
      { businessId, dailyReferenceNumber: DAILY_REFERENCE },
      {
        $set: {
          isDailyReportOpen: false,
          previouslyClosed: true,
          employeesDailySalesReport: [
            {
              userId: new Types.ObjectId(),
              totalNetPaidAmount: 18,
              totalSalesBeforeAdjustments: 18,
              totalCostOfGoodsSold: 4,
            },
          ],
        },
      },
    );

    const response = await cancel(app, managerAuth);
    const body = expectProblem(response, 409, "conflict");
    expect(body.detail).toBe("Reopen the work day before changing this bill");

    expect(await Order.findById(orderId).lean()).not.toBeNull();
    const inventory = await Inventory.findById(inventoryId).lean();
    expect(inventory?.inventoryGoods?.[0]?.dynamicSystemCount).toBe(8);
    const report = await DailySalesReport.findOne({
      businessId,
      dailyReferenceNumber: DAILY_REFERENCE,
    }).lean();
    expect(report?.employeesDailySalesReport?.[0]?.totalNetPaidAmount).toBe(18);
  });

  it("refuses a settled order while the work day is still open", async () => {
    const app = await getTestApp();
    await Order.updateOne({ _id: orderId }, { $set: { billingStatus: "Paid" } });

    const response = await cancel(app, managerAuth);
    const body = expectProblem(response, 409, "conflict");
    expect(body.detail).toBe(
      "A settled order stays final until the work day is reopened",
    );

    expect(await Order.findById(orderId).lean()).not.toBeNull();
    const inventory = await Inventory.findById(inventoryId).lean();
    expect(inventory?.inventoryGoods?.[0]?.dynamicSystemCount).toBe(8);
  });

  it("cancels a settled order on a reopened day, clears the report, and flags the bill edited", async () => {
    const app = await getTestApp();
    await Order.updateOne(
      { _id: orderId },
      {
        $set: {
          billingStatus: "Paid",
          createdByUserId: managerUserId,
          orderTips: 1,
          paymentMethod: [
            {
              paymentMethodType: "Card",
              methodBranch: "Visa",
              methodSalesTotal: 18,
            },
          ],
        },
      },
    );
    await DailySalesReport.updateOne(
      { businessId, dailyReferenceNumber: DAILY_REFERENCE },
      {
        $set: {
          isDailyReportOpen: true,
          previouslyClosed: true,
          employeesDailySalesReport: [
            {
              userId: managerUserId,
              totalSalesBeforeAdjustments: 18,
              totalNetPaidAmount: 18,
              totalTipsReceived: 1,
              totalCostOfGoodsSold: 4,
              soldGoods: [
                {
                  businessGoodId: (await Order.findById(orderId).lean())?.businessGoodId,
                  quantity: 1,
                  totalPrice: 18,
                  totalCostPrice: 4,
                },
              ],
              employeePaymentMethods: [
                {
                  paymentMethodType: "Card",
                  methodBranch: "Visa",
                  methodSalesTotal: 18,
                },
              ],
            },
          ],
        },
      },
    );

    const response = await cancel(app, managerAuth);
    expect(response.statusCode, response.body).toBe(204);

    const sitting = await SalesInstance.findById(salesInstanceId).lean();
    expect(sitting?.edited).toBe(true);
    const report = await DailySalesReport.findOne({
      businessId,
      dailyReferenceNumber: DAILY_REFERENCE,
    }).lean();
    expect(report?.edited).toBe(true);
    const bucket = report?.employeesDailySalesReport?.[0];
    expect(bucket?.totalNetPaidAmount).toBe(0);
    expect(bucket?.totalSalesBeforeAdjustments).toBe(0);
    expect(bucket?.totalTipsReceived).toBe(0);
    expect(bucket?.totalCostOfGoodsSold).toBe(0);
    expect(bucket?.soldGoods ?? []).toEqual([]);
    expect(bucket?.employeePaymentMethods ?? []).toEqual([]);
    expect(bucket?.totalVoidValue ?? 0).toBe(0);

    const inventory = await Inventory.findById(inventoryId).lean();
    expect(inventory?.inventoryGoods?.[0]?.dynamicSystemCount).toBe(10);
    expect(
      await Order.findById(orderId).setOptions({ includeDeleted: true }).lean(),
    ).toBeNull();
  });

  it.each([
    ["Void", "totalVoidValue", "voidedGoods", "voidValueByReason", "wrongItem"],
    [
      "Invitation",
      "totalInvitedValue",
      "invitedGoods",
      "invitedValueByReason",
      "vipMarketing",
    ],
  ] as const)(
    "cancels a %s order, restores stock, and drops it from the report",
    async (billingStatus, totalField, goodsField, reasonField, reasonCode) => {
      const app = await getTestApp();
      const businessGoodId = (await Order.findById(orderId).lean())?.businessGoodId;
      await Order.updateOne(
        { _id: orderId },
        { $set: { billingStatus, billingReasonCode: reasonCode } },
      );
      await DailySalesReport.updateOne(
        { businessId, dailyReferenceNumber: DAILY_REFERENCE },
        {
          $set: {
            employeesDailySalesReport: [
              {
                userId: managerUserId,
                totalCostOfGoodsSold: 4,
                [totalField]: 18,
                [goodsField]: [
                  {
                    businessGoodId,
                    quantity: 1,
                    totalPrice: 18,
                    totalCostPrice: 4,
                  },
                ],
                [reasonField]: [{ reasonCode, totalValue: 18 }],
              },
            ],
          },
        },
      );

      const response = await cancel(app, managerAuth);
      expect(response.statusCode, response.body).toBe(204);

      const report = await DailySalesReport.findOne({
        businessId,
        dailyReferenceNumber: DAILY_REFERENCE,
      }).lean();
      const bucket = report?.employeesDailySalesReport?.[0] as
        | Record<string, unknown>
        | undefined;
      expect(bucket?.[totalField] ?? 0).toBe(0);
      expect(bucket?.totalCostOfGoodsSold).toBe(0);
      expect(bucket?.[goodsField] ?? []).toEqual([]);
      expect(bucket?.[reasonField] ?? []).toEqual([]);
      const inventory = await Inventory.findById(inventoryId).lean();
      expect(inventory?.inventoryGoods?.[0]?.dynamicSystemCount).toBe(10);
      expect(
        await Order.findById(orderId).setOptions({ includeDeleted: true }).lean(),
      ).toBeNull();
    },
  );

  it("requires an Idempotency-Key and replays the first cancel without restoring stock twice", async () => {
    const app = await getTestApp();

    const missingKey = await injectWithRouteAuth(app, {
      method: "DELETE",
      url: `/api/v1/orders/${orderId}`,
      headers: { authorization: managerAuth },
    });
    expectProblem(missingKey, 400, "bad-request");
    expect(await Order.findById(orderId).lean()).not.toBeNull();
    const before = await Inventory.findById(inventoryId).lean();
    expect(before?.inventoryGoods?.[0]?.dynamicSystemCount).toBe(8);

    const key = "cancel-retry";
    const first = await cancel(app, managerAuth, orderId, key);
    expect(first.statusCode, first.body).toBe(204);
    expect(first.body).toBe("");
    expect(first.headers["idempotency-key"]).toBe(key);
    expect(
      await Order.findById(orderId).setOptions({ includeDeleted: true }).lean(),
    ).toBeNull();
    const afterFirst = await Inventory.findById(inventoryId).lean();
    expect(afterFirst?.inventoryGoods?.[0]?.dynamicSystemCount).toBe(10);

    const retry = await cancel(app, managerAuth, orderId, key);
    expect(retry.statusCode, retry.body).toBe(204);
    expect(retry.body).toBe("");
    expect(retry.headers["idempotency-key"]).toBe(key);
    expect(
      await Order.findById(orderId).setOptions({ includeDeleted: true }).lean(),
    ).toBeNull();
    const afterRetry = await Inventory.findById(inventoryId).lean();
    expect(afterRetry?.inventoryGoods?.[0]?.dynamicSystemCount).toBe(10);
    const report = await DailySalesReport.findOne({
      businessId,
      dailyReferenceNumber: DAILY_REFERENCE,
    }).lean();
    expect(report?.edited).not.toBe(true);

    await markAttemptInFlight(key);
    const inFlight = await cancel(app, managerAuth, orderId, key);
    expectProblem(inFlight, 409, "idempotency-in-progress");
    const afterInFlight = await Inventory.findById(inventoryId).lean();
    expect(afterInFlight?.inventoryGoods?.[0]?.dynamicSystemCount).toBe(10);
  });
});
