/**
 * PATCH /orders/:orderId/void and PATCH /orders/:orderId/invitation —
 * a manager voids or invites one sent order with a catalogue reason.
 *
 * The line stays on the bill, uncharged and in the daily report. Stock is
 * left where the send put it. The reason stays off every guest read.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { Types } from "mongoose";
import { getTestApp, generateTestToken, resetTestApp } from "../setup.ts";
import { injectWithRouteAuth } from "../helpers/auth.ts";
import { markAttemptInFlight, testRequestHeaders } from "../helpers/idempotency.ts";
import {
  createTestBatch,
  createTestBusiness,
  createTestEmployeeMembership,
  createTestOwnerCompany,
} from "../helpers/fixtures.ts";
import Order from "../../src/models/order.ts";
import AuditEntry from "../../src/models/auditEntry.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import SalesPoint from "../../src/models/salesPoint.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import DailySalesReport from "../../src/models/dailySalesReport.ts";
import Inventory from "../../src/models/inventory.ts";
import Supplier from "../../src/models/supplier.ts";
import SupplierGood from "../../src/models/supplierGood.ts";
import User from "../../src/models/user.ts";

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

const DAILY_REFERENCE = 20261214;

function isJson(response: { headers: Record<string, unknown> }): boolean {
  return String(response.headers["content-type"]).includes("application/json");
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

const expectProblem = (
  response: {
    statusCode: number;
    headers: Record<string, unknown>;
    json: () => { type?: string; status?: number; detail?: string };
  },
  status: number,
  typeSlug: string,
) => {
  expect(response.statusCode).toBe(status);
  expect(String(response.headers["content-type"])).toContain(
    "application/problem+json",
  );
  const body = response.json();
  expect(body.type).toBe(`https://restaurant-pos.app/errors/${typeSlug}`);
  expect(body.status).toBe(status);
  return body;
};

describe("PATCH /api/v1/orders/:orderId/void and /invitation", () => {
  let businessId: Types.ObjectId;
  let orderId: Types.ObjectId;
  let salesInstanceId: Types.ObjectId;
  let inventoryId: Types.ObjectId;
  let businessGoodId: Types.ObjectId;
  let createdByUserId: Types.ObjectId;
  let managerAuth: string;
  let ownerAuth: string;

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
      tradeName: `VI-${unique}`,
      legalName: `VI LLC ${unique}`,
      email: `vi-${unique}@restaurant.com`,
      phoneNumber: "1234567890",
      taxNumber: `TAX-VI-${unique}`,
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
          dynamicSystemCount: 10,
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
    businessGoodId = businessGood._id;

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
    createdByUserId = manager.user._id;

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
      comments: "No onion",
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
    const batch = await createTestBatch({
      identificationCode: "261215tue4361",
      businessId,
      salesInstanceId,
    });
    await Order.updateOne({ _id: orderId }, { $set: { batchId: batch._id } });

    await DailySalesReport.create({
      businessId,
      dailyReferenceNumber: DAILY_REFERENCE,
      isDailyReportOpen: true,
      timeCountdownToClose: Date.now() + 86_400_000,
    });
  });

  it("voids a sent order, keeps it on the bill uncharged, records it in the report, and leaves stock", async () => {
    const app = await getTestApp();
    const response = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/void`,
      headers: testRequestHeaders("PATCH", managerAuth),
      payload: { reasonCode: "wrongItem" },
    });

    expect(response.statusCode).toBe(200);
    expect(isJson(response)).toBe(true);
    expect(response.json()).toEqual({
      billingStatus: "Void",
      billingReasonCode: "wrongItem",
    });

    const stored = await Order.findById(orderId)
      .select("+billingReasonCode +billingReasonNote")
      .lean();
    expect(stored?.billingStatus).toBe("Void");
    expect(stored?.orderStatus).toBe("Sent");
    expect(stored?.orderGrossPrice).toBe(18);
    expect(stored?.orderNetPrice).toBe(18);
    expect(stored?.orderCostPrice).toBe(4);
    expect(stored?.comments).toBe("No onion");
    expect(stored?.billingReasonCode).toBe("wrongItem");
    expect(stored?.billingReasonNote).toBeUndefined();
    expect(stored?.deleted).not.toBe(true);

    const detail = await injectWithRouteAuth(app, {
      method: "GET",
      url: `/api/v1/orders/${orderId}`,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().billingStatus).toBe("Void");
    expect(detail.json().comments).toBe("No onion");
    expect(detail.json()).not.toHaveProperty("billingReasonCode");
    expect(detail.json()).not.toHaveProperty("billingReasonNote");

    const asManager = await injectWithRouteAuth(app, {
      method: "GET",
      url: `/api/v1/orders/${orderId}`,
      headers: { authorization: managerAuth },
    });
    expect(asManager.json().billingReasonCode).toBe("wrongItem");
    expect(asManager.json()).not.toHaveProperty("billingReasonNote");

    const waiter = await createActor("waiter");
    await createTestEmployeeMembership({
      businessId,
      userId: waiter.user._id,
      roles: ["Waiter"],
    });
    const asWaiter = await injectWithRouteAuth(app, {
      method: "GET",
      url: `/api/v1/orders/${orderId}`,
      headers: { authorization: waiter.authorization },
    });
    expect(asWaiter.json()).not.toHaveProperty("billingReasonCode");

    const sittings = await injectWithRouteAuth(app, {
      method: "GET",
      url: "/api/v1/salesInstances",
    });
    const sitting = sittings
      .json()
      .find((candidate: { _id: string }) => candidate._id === String(salesInstanceId));
    const line = sitting.batches[0].orders.find(
      (candidate: { _id: string }) => candidate._id === String(orderId),
    );
    expect(line.billingStatus).toBe("Void");
    expect(line.orderNetPrice).toBe(18);
    expect(line).not.toHaveProperty("billingReasonCode");
    expect(line).not.toHaveProperty("billingReasonNote");

    const staffSittings = await injectWithRouteAuth(app, {
      method: "GET",
      url: "/api/v1/salesInstances",
      headers: { authorization: managerAuth },
    });
    const staffLine = staffSittings
      .json()
      .find((candidate: { _id: string }) => candidate._id === String(salesInstanceId))
      .batches[0].orders.find(
        (candidate: { _id: string }) => candidate._id === String(orderId),
      );
    expect(staffLine.billingReasonCode).toBe("wrongItem");
    expect(staffLine).not.toHaveProperty("billingReasonNote");

    const report = await DailySalesReport.findOne({
      businessId,
      dailyReferenceNumber: DAILY_REFERENCE,
    }).lean();
    const bucket = report?.employeesDailySalesReport?.[0];
    expect(bucket?.totalVoidValue).toBe(18);
    expect(bucket?.totalInvitedValue).toBe(0);
    expect(bucket?.totalCostOfGoodsSold).toBe(4);
    expect(bucket?.voidedGoods).toEqual([
      expect.objectContaining({
        quantity: 1,
        totalPrice: 18,
        totalCostPrice: 4,
      }),
    ]);
    expect(bucket?.voidValueByReason).toEqual([
      { reasonCode: "wrongItem", totalValue: 18 },
    ]);
    expect(report?.edited).not.toBe(true);

    const inventory = await Inventory.findById(inventoryId).lean();
    expect(inventory?.inventoryGoods?.[0]?.dynamicSystemCount).toBe(10);

    const entry = await AuditEntry.findOne({ "target.id": orderId }).lean();
    expect(entry?.actKind).toBe("order.voided");
    expect(entry?.payload).toEqual({ reasonCode: "wrongItem" });
  });

  it("invites a sent order with an invitation reason and keeps the kitchen comment", async () => {
    const app = await getTestApp();
    const response = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/invitation`,
      headers: testRequestHeaders("PATCH", managerAuth),
      payload: { reasonCode: "staffEmployeeMeal" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      billingStatus: "Invitation",
      billingReasonCode: "staffEmployeeMeal",
    });

    const stored = await Order.findById(orderId)
      .select("+billingReasonCode +billingReasonNote")
      .lean();
    expect(stored?.billingStatus).toBe("Invitation");
    expect(stored?.comments).toBe("No onion");
    expect(stored?.orderNetPrice).toBe(18);
    expect(stored?.billingReasonCode).toBe("staffEmployeeMeal");
    expect(stored?.billingReasonNote).toBeUndefined();

    const detail = await injectWithRouteAuth(app, {
      method: "GET",
      url: `/api/v1/orders/${orderId}`,
    });
    expect(detail.json().billingStatus).toBe("Invitation");
    expect(detail.json()).not.toHaveProperty("billingReasonCode");
    expect(detail.json()).not.toHaveProperty("billingReasonNote");

    const report = await DailySalesReport.findOne({
      businessId,
      dailyReferenceNumber: DAILY_REFERENCE,
    }).lean();
    const bucket = report?.employeesDailySalesReport?.[0];
    expect(bucket?.totalInvitedValue).toBe(18);
    expect(bucket?.totalVoidValue).toBe(0);
    expect(bucket?.invitedGoods).toEqual([
      expect.objectContaining({ quantity: 1, totalPrice: 18, totalCostPrice: 4 }),
    ]);
    expect(bucket?.invitedValueByReason).toEqual([
      { reasonCode: "staffEmployeeMeal", totalValue: 18 },
    ]);

    const inventory = await Inventory.findById(inventoryId).lean();
    expect(inventory?.inventoryGoods?.[0]?.dynamicSystemCount).toBe(10);

    const entry = await AuditEntry.findOne({ "target.id": orderId }).lean();
    expect(entry?.actKind).toBe("order.invited");
    expect(entry?.payload).toEqual({ reasonCode: "staffEmployeeMeal" });
  });

  it("stores an Other note on a void and hides it from the order read", async () => {
    const app = await getTestApp();
    const response = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/void`,
      headers: testRequestHeaders("PATCH", managerAuth),
      payload: { reasonCode: "other", reasonNote: "  Walked out  " },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      billingStatus: "Void",
      billingReasonCode: "other",
      billingReasonNote: "Walked out",
    });

    const stored = await Order.findById(orderId)
      .select("+billingReasonCode +billingReasonNote")
      .lean();
    expect(stored?.billingReasonCode).toBe("other");
    expect(stored?.billingReasonNote).toBe("Walked out");
    expect(stored?.comments).toBe("No onion");

    const detail = await injectWithRouteAuth(app, {
      method: "GET",
      url: `/api/v1/orders/${orderId}`,
    });
    expect(detail.json()).not.toHaveProperty("billingReasonCode");
    expect(detail.json()).not.toHaveProperty("billingReasonNote");

    const entry = await AuditEntry.findOne({ "target.id": orderId }).lean();
    expect(entry?.payload).toEqual({
      reasonCode: "other",
      reasonNote: "Walked out",
    });
  });

  it("refuses a missing, wrong-catalogue, retired, or noted non-Other reason and writes nothing", async () => {
    const app = await getTestApp();
    const cases = [
      {
        url: `/api/v1/orders/${orderId}/void`,
        payload: {},
        slug: "validation",
      },
      {
        url: `/api/v1/orders/${orderId}/void`,
        payload: { reasonCode: "staffEmployeeMeal" },
        slug: "bad-request",
        detail: "Unknown reason code for this act",
      },
      {
        url: `/api/v1/orders/${orderId}/invitation`,
        payload: { reasonCode: "wrongItem" },
        slug: "bad-request",
        detail: "Unknown reason code for this act",
      },
      {
        url: `/api/v1/orders/${orderId}/void`,
        payload: { reasonCode: "retiredVoidReason" },
        slug: "bad-request",
        detail: "Reason code is retired",
      },
      {
        url: `/api/v1/orders/${orderId}/invitation`,
        payload: { reasonCode: "retiredInvitationReason" },
        slug: "bad-request",
        detail: "Reason code is retired",
      },
      {
        url: `/api/v1/orders/${orderId}/void`,
        payload: { reasonCode: "wrongItem", reasonNote: "Extra" },
        slug: "bad-request",
        detail: "A note is only allowed with the Other reason code",
      },
      {
        url: `/api/v1/orders/${orderId}/invitation`,
        payload: { reasonCode: "guestRecovery", reasonNote: "Extra" },
        slug: "bad-request",
        detail: "A note is only allowed with the Other reason code",
      },
    ];

    for (const candidate of cases) {
      const response = await injectWithRouteAuth(app, {
        method: "PATCH",
        url: candidate.url,
        headers: testRequestHeaders("PATCH", managerAuth),
        payload: candidate.payload,
      });
      const body = expectProblem(response, 400, candidate.slug);
      if (candidate.detail) {
        expect(body.detail).toBe(candidate.detail);
      }
    }

    const stored = await Order.findById(orderId)
      .select("+billingReasonCode +billingReasonNote")
      .lean();
    expect(stored?.billingStatus).toBe("Open");
    expect(stored?.billingReasonCode).toBeUndefined();
    expect(stored?.billingReasonNote).toBeUndefined();
    const inventory = await Inventory.findById(inventoryId).lean();
    expect(inventory?.inventoryGoods?.[0]?.dynamicSystemCount).toBe(10);
    expect(await AuditEntry.countDocuments({ "target.id": orderId })).toBe(0);
  });

  it("voids a legacy order whose status was never stored", async () => {
    const app = await getTestApp();
    await Order.updateOne({ _id: orderId }, { $unset: { orderStatus: "" } });

    const response = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/void`,
      headers: testRequestHeaders("PATCH", managerAuth),
      payload: { reasonCode: "outOfStock" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      billingStatus: "Void",
      billingReasonCode: "outOfStock",
    });
  });

  it("refuses a draft order", async () => {
    const app = await getTestApp();
    await Order.updateOne({ _id: orderId }, { $set: { orderStatus: "Draft" } });

    const response = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/void`,
      headers: testRequestHeaders("PATCH", managerAuth),
      payload: { reasonCode: "wrongItem" },
    });
    expectProblem(response, 409, "conflict");

    const stored = await Order.findById(orderId).lean();
    expect(stored?.billingStatus).toBe("Open");
    expect(stored?.orderStatus).toBe("Draft");
    const inventory = await Inventory.findById(inventoryId).lean();
    expect(inventory?.inventoryGoods?.[0]?.dynamicSystemCount).toBe(10);
    expect(await AuditEntry.countDocuments({ "target.id": orderId })).toBe(0);
  });

  it("refuses to void an order that is already uncharged", async () => {
    const app = await getTestApp();
    const first = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/void`,
      headers: testRequestHeaders("PATCH", managerAuth),
      payload: { reasonCode: "duplicateEntry" },
    });
    expect(first.statusCode).toBe(200);

    const second = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/invitation`,
      headers: testRequestHeaders("PATCH", managerAuth),
      payload: { reasonCode: "guestRecovery" },
    });
    const body = expectProblem(second, 409, "conflict");
    expect(body.detail).toBe(
      "Only an open or paid order can be voided or invited",
    );

    const report = await DailySalesReport.findOne({
      businessId,
      dailyReferenceNumber: DAILY_REFERENCE,
    }).lean();
    expect(report?.employeesDailySalesReport?.[0]?.totalVoidValue).toBe(18);
    expect(report?.employeesDailySalesReport?.[0]?.totalInvitedValue).toBe(0);
  });

  it("refuses an employee, a supervisor, a customer, and a manager of another venue", async () => {
    const app = await getTestApp();
    const employee = await createActor("employee");
    await createTestEmployeeMembership({
      businessId,
      userId: employee.user._id,
      roles: ["Waiter"],
    });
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
      employee.authorization,
      supervisor.authorization,
      customer.authorization,
      outsider.authorization,
    ]) {
      const response = await injectWithRouteAuth(app, {
        method: "PATCH",
        url: `/api/v1/orders/${orderId}/void`,
        headers: testRequestHeaders("PATCH", authorization),
        payload: { reasonCode: "wrongItem" },
      });
      expectProblem(response, 403, "forbidden");
    }

    const stored = await Order.findById(orderId).lean();
    expect(stored?.billingStatus).toBe("Open");
    expect(await AuditEntry.countDocuments({ "target.id": orderId })).toBe(0);
  });

  it("lets an Owner void a sent order", async () => {
    const app = await getTestApp();
    const response = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/void`,
      headers: testRequestHeaders("PATCH", ownerAuth),
      payload: { reasonCode: "trainingTest" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      billingStatus: "Void",
      billingReasonCode: "trainingTest",
    });
    const stored = await Order.findById(orderId)
      .select("+billingReasonCode")
      .lean();
    expect(stored?.billingReasonCode).toBe("trainingTest");
  });

  it("refuses a void while the work day is closed", async () => {
    const app = await getTestApp();
    await DailySalesReport.updateOne(
      { businessId, dailyReferenceNumber: DAILY_REFERENCE },
      { $set: { isDailyReportOpen: false, previouslyClosed: true } },
    );

    const response = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/void`,
      headers: testRequestHeaders("PATCH", managerAuth),
      payload: { reasonCode: "wrongItem" },
    });
    const body = expectProblem(response, 409, "conflict");
    expect(body.detail).toBe("Reopen the work day before changing this bill");

    const stored = await Order.findById(orderId).lean();
    expect(stored?.billingStatus).toBe("Open");
    const inventory = await Inventory.findById(inventoryId).lean();
    expect(inventory?.inventoryGoods?.[0]?.dynamicSystemCount).toBe(10);
  });

  it("voids a sent order on a reopened day and flags the bill and the report edited", async () => {
    const app = await getTestApp();
    await DailySalesReport.updateOne(
      { businessId, dailyReferenceNumber: DAILY_REFERENCE },
      { $set: { isDailyReportOpen: true, previouslyClosed: true } },
    );

    const response = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/invitation`,
      headers: testRequestHeaders("PATCH", managerAuth),
      payload: { reasonCode: "vipMarketing" },
    });
    expect(response.statusCode).toBe(200);

    const sitting = await SalesInstance.findById(salesInstanceId).lean();
    expect(sitting?.edited).toBe(true);
    const report = await DailySalesReport.findOne({
      businessId,
      dailyReferenceNumber: DAILY_REFERENCE,
    }).lean();
    expect(report?.edited).toBe(true);
    expect(report?.employeesDailySalesReport?.[0]?.invitedValueByReason).toEqual([
      { reasonCode: "vipMarketing", totalValue: 18 },
    ]);
  });

  it("refuses a paid order while the work day is still open", async () => {
    const app = await getTestApp();
    await Order.updateOne({ _id: orderId }, { $set: { billingStatus: "Paid" } });

    const response = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/void`,
      headers: testRequestHeaders("PATCH", managerAuth),
      payload: { reasonCode: "customerChangedMind" },
    });
    const body = expectProblem(response, 409, "conflict");
    expect(body.detail).toBe(
      "A settled order stays final until the work day is reopened",
    );

    const stored = await Order.findById(orderId).lean();
    expect(stored?.billingStatus).toBe("Paid");
    const inventory = await Inventory.findById(inventoryId).lean();
    expect(inventory?.inventoryGoods?.[0]?.dynamicSystemCount).toBe(10);
  });

  it("voids a paid sent order on a reopened day and reverses the paid posting without restoring stock", async () => {
    const app = await getTestApp();
    await Order.updateOne(
      { _id: orderId },
      {
        $set: {
          billingStatus: "Paid",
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
              userId: createdByUserId,
              totalSalesBeforeAdjustments: 18,
              totalNetPaidAmount: 18,
              totalCostOfGoodsSold: 4,
              totalVoidValue: 0,
              employeePaymentMethods: [
                {
                  paymentMethodType: "Card",
                  methodBranch: "Visa",
                  methodSalesTotal: 18,
                },
              ],
              soldGoods: [{ businessGoodId, quantity: 1 }],
            },
          ],
        },
      },
    );

    const response = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/void`,
      headers: testRequestHeaders("PATCH", managerAuth),
      payload: { reasonCode: "customerChangedMind" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().billingStatus).toBe("Void");

    const stored = await Order.findById(orderId).lean();
    expect(stored?.billingStatus).toBe("Void");
    expect(stored?.orderNetPrice).toBe(18);

    const report = await DailySalesReport.findOne({
      businessId,
      dailyReferenceNumber: DAILY_REFERENCE,
    }).lean();
    const bucket = report?.employeesDailySalesReport?.[0];
    expect(bucket?.totalVoidValue).toBe(18);
    expect(bucket?.totalNetPaidAmount).toBe(0);
    expect(bucket?.totalSalesBeforeAdjustments).toBe(0);
    expect(bucket?.totalCostOfGoodsSold).toBe(4);
    expect(bucket?.soldGoods ?? []).toEqual([]);
    expect(bucket?.employeePaymentMethods ?? []).toEqual([]);
    expect(bucket?.voidValueByReason).toEqual([
      { reasonCode: "customerChangedMind", totalValue: 18 },
    ]);

    const inventory = await Inventory.findById(inventoryId).lean();
    expect(inventory?.inventoryGoods?.[0]?.dynamicSystemCount).toBe(10);
  });

  it("requires an Idempotency-Key and replays a void retry without applying it twice", async () => {
    const app = await getTestApp();
    const url = `/api/v1/orders/${orderId}/void`;
    const payload = { reasonCode: "wrongItem" };

    const missingKey = await injectWithRouteAuth(app, {
      method: "PATCH",
      url,
      headers: { authorization: managerAuth },
      payload,
    });
    expectProblem(missingKey, 400, "bad-request");
    expect((await Order.findById(orderId).lean())?.billingStatus).toBe("Open");
    expect(await AuditEntry.countDocuments({ "target.id": orderId })).toBe(0);

    const key = "void-retry";
    const headers = testRequestHeaders("PATCH", managerAuth, key);
    const first = await injectWithRouteAuth(app, {
      method: "PATCH",
      url,
      headers,
      payload,
    });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.headers["idempotency-key"]).toBe(key);
    expect(first.json()).toEqual({
      billingStatus: "Void",
      billingReasonCode: "wrongItem",
    });
    expect(await AuditEntry.countDocuments({ "target.id": orderId })).toBe(1);

    const retry = await injectWithRouteAuth(app, {
      method: "PATCH",
      url,
      headers,
      payload,
    });
    expect(retry.statusCode, retry.body).toBe(200);
    expect(retry.headers["idempotency-key"]).toBe(key);
    expect(retry.json()).toEqual(first.json());
    expect(await AuditEntry.countDocuments({ "target.id": orderId })).toBe(1);
    const reportAfterRetry = await DailySalesReport.findOne({
      businessId,
      dailyReferenceNumber: DAILY_REFERENCE,
    }).lean();
    expect(reportAfterRetry?.employeesDailySalesReport?.[0]?.totalVoidValue).toBe(
      18,
    );

    const different = await injectWithRouteAuth(app, {
      method: "PATCH",
      url,
      headers,
      payload: { reasonCode: "outOfStock" },
    });
    expectProblem(different, 409, "conflict");
    const stored = await Order.findById(orderId)
      .select("+billingReasonCode")
      .lean();
    expect(stored?.billingStatus).toBe("Void");
    expect(stored?.billingReasonCode).toBe("wrongItem");
    expect(await AuditEntry.countDocuments({ "target.id": orderId })).toBe(1);

    await markAttemptInFlight(key);
    const inFlight = await injectWithRouteAuth(app, {
      method: "PATCH",
      url,
      headers,
      payload,
    });
    expectProblem(inFlight, 409, "idempotency-in-progress");
    expect(await AuditEntry.countDocuments({ "target.id": orderId })).toBe(1);
  });

  it("requires an Idempotency-Key and replays an invitation retry without applying it twice", async () => {
    const app = await getTestApp();
    const url = `/api/v1/orders/${orderId}/invitation`;
    const payload = { reasonCode: "staffEmployeeMeal" };

    const missingKey = await injectWithRouteAuth(app, {
      method: "PATCH",
      url,
      headers: { authorization: managerAuth },
      payload,
    });
    expectProblem(missingKey, 400, "bad-request");
    expect((await Order.findById(orderId).lean())?.billingStatus).toBe("Open");
    expect(await AuditEntry.countDocuments({ "target.id": orderId })).toBe(0);

    const key = "invitation-retry";
    const headers = testRequestHeaders("PATCH", managerAuth, key);
    const first = await injectWithRouteAuth(app, {
      method: "PATCH",
      url,
      headers,
      payload,
    });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.headers["idempotency-key"]).toBe(key);
    expect(first.json()).toEqual({
      billingStatus: "Invitation",
      billingReasonCode: "staffEmployeeMeal",
    });
    expect(await AuditEntry.countDocuments({ "target.id": orderId })).toBe(1);

    const retry = await injectWithRouteAuth(app, {
      method: "PATCH",
      url,
      headers,
      payload,
    });
    expect(retry.statusCode, retry.body).toBe(200);
    expect(retry.headers["idempotency-key"]).toBe(key);
    expect(retry.json()).toEqual(first.json());
    expect(await AuditEntry.countDocuments({ "target.id": orderId })).toBe(1);
    const reportAfterRetry = await DailySalesReport.findOne({
      businessId,
      dailyReferenceNumber: DAILY_REFERENCE,
    }).lean();
    expect(
      reportAfterRetry?.employeesDailySalesReport?.[0]?.totalInvitedValue,
    ).toBe(18);

    const different = await injectWithRouteAuth(app, {
      method: "PATCH",
      url,
      headers,
      payload: { reasonCode: "vipMarketing" },
    });
    expectProblem(different, 409, "conflict");
    const stored = await Order.findById(orderId)
      .select("+billingReasonCode")
      .lean();
    expect(stored?.billingStatus).toBe("Invitation");
    expect(stored?.billingReasonCode).toBe("staffEmployeeMeal");
    expect(await AuditEntry.countDocuments({ "target.id": orderId })).toBe(1);

    await markAttemptInFlight(key);
    const inFlight = await injectWithRouteAuth(app, {
      method: "PATCH",
      url,
      headers,
      payload,
    });
    expectProblem(inFlight, 409, "idempotency-in-progress");
    expect(await AuditEntry.countDocuments({ "target.id": orderId })).toBe(1);
  });
});
