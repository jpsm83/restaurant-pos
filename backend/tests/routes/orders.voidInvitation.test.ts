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
import {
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
      salesGroup: [{ orderCode: "A1", ordersIds: [orderId] }],
    });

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
      headers: { authorization: managerAuth },
      payload: { reasonCode: "wrongItem" },
    });

    expect(response.statusCode).toBe(200);
    expect(isJson(response)).toBe(true);
    expect(response.json()).toEqual({ billingStatus: "Void" });
    expect(response.json()).not.toHaveProperty("billingReasonCode");
    expect(response.json()).not.toHaveProperty("billingReasonNote");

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

    const sittings = await injectWithRouteAuth(app, {
      method: "GET",
      url: "/api/v1/salesInstances",
    });
    const sitting = sittings
      .json()
      .find((candidate: { _id: string }) => candidate._id === String(salesInstanceId));
    const line = sitting.salesGroup[0].ordersIds.find(
      (candidate: { _id: string }) => candidate._id === String(orderId),
    );
    expect(line.billingStatus).toBe("Void");
    expect(line.orderNetPrice).toBe(18);
    expect(line).not.toHaveProperty("billingReasonCode");
    expect(line).not.toHaveProperty("billingReasonNote");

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
      headers: { authorization: managerAuth },
      payload: { reasonCode: "staffEmployeeMeal" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ billingStatus: "Invitation" });
    expect(response.json()).not.toHaveProperty("billingReasonCode");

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
      headers: { authorization: managerAuth },
      payload: { reasonCode: "other", reasonNote: "  Walked out  " },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).not.toHaveProperty("billingReasonNote");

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
        headers: { authorization: managerAuth },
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
      headers: { authorization: managerAuth },
      payload: { reasonCode: "outOfStock" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ billingStatus: "Void" });
  });

  it("refuses a draft order", async () => {
    const app = await getTestApp();
    await Order.updateOne({ _id: orderId }, { $set: { orderStatus: "Draft" } });

    const response = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/void`,
      headers: { authorization: managerAuth },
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
      headers: { authorization: managerAuth },
      payload: { reasonCode: "duplicateEntry" },
    });
    expect(first.statusCode).toBe(200);

    const second = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/invitation`,
      headers: { authorization: managerAuth },
      payload: { reasonCode: "guestRecovery" },
    });
    const body = expectProblem(second, 409, "conflict");
    expect(body.detail).toBe("Only an open order can be voided or invited");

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
        headers: { authorization },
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
      headers: { authorization: ownerAuth },
      payload: { reasonCode: "trainingTest" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ billingStatus: "Void" });
    const stored = await Order.findById(orderId)
      .select("+billingReasonCode")
      .lean();
    expect(stored?.billingReasonCode).toBe("trainingTest");
  });
});
