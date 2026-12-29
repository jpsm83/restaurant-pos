/**
 * PATCH /orders/:orderId/manual-discount — a manager applies a percentage
 * discount with a manual-discount reason to one open order.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { Types } from "mongoose";
import { getTestApp, generateTestToken, resetTestApp } from "../setup.ts";
import { injectWithRouteAuth } from "../helpers/auth.ts";
import {
  expectIdempotentReplay,
  testRequestHeaders,
} from "../helpers/idempotency.ts";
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
import User from "../../src/models/user.ts";

// A synthetic retired code proves the rejection without retiring a product code.
vi.mock("restaurant-pos-packages/operationalReasons", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("restaurant-pos-packages/operationalReasons")
    >();
  const catalogues = {
    ...actual.OPERATIONAL_REASON_CATALOGUES,
    manualDiscount: [
      ...actual.OPERATIONAL_REASON_CATALOGUES.manualDiscount,
      {
        code: "retiredManualDiscount",
        label: "Retired manual discount",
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

describe("PATCH /api/v1/orders/:orderId/manual-discount", () => {
  let businessId: Types.ObjectId;
  let businessGoodId: Types.ObjectId;
  let salesInstanceId: Types.ObjectId;
  let orderId: Types.ObjectId;
  let managerUserId: Types.ObjectId;
  let managerAuth: string;
  let ownerAuth: string;

  beforeEach(async () => {
    await resetTestApp();
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const ownerBundle = await createTestOwnerCompany();
    const ownerToken = await generateTestToken({
      id: String(ownerBundle.user._id),
      email: ownerBundle.user.personalDetails.email,
      type: "user",
      role: "Customer",
    });
    ownerAuth = ownerToken;
    const business = await createTestBusiness({
      companyId: ownerBundle.company._id,
      tradeName: `MD-${unique}`,
      legalName: `MD LLC ${unique}`,
      email: `md-${unique}@restaurant.com`,
      phoneNumber: "1234567890",
      taxNumber: `TAX-MD-${unique}`,
      currencyTrade: "USD",
      address: addr,
    });
    businessId = business._id;

    const salesPoint = await SalesPoint.create({
      businessId,
      salesPointName: "Main Counter",
      salesPointType: "Counter",
    });

    const businessGood = await BusinessGood.create({
      businessId,
      name: "Burger",
      keyword: "burger",
      mainCategory: "Food",
      onMenu: true,
      available: true,
      sellingPrice: 80,
      costPrice: 20,
    });
    businessGoodId = businessGood._id;

    const manager = await createActor("manager");
    managerUserId = manager.user._id;
    await createTestEmployeeMembership({
      businessId,
      userId: managerUserId,
      roles: ["Manager"],
    });
    managerAuth = manager.authorization;

    const order = await Order.create({
      businessId,
      businessGoodId,
      salesInstanceId: new Types.ObjectId(),
      dailyReferenceNumber: 1,
      billingStatus: "Open",
      orderStatus: "Sent",
      orderGrossPrice: 80,
      orderNetPrice: 64,
      orderCostPrice: 20,
      promotionApplyed: "Lunch deal",
      discountPercentage: 20,
    });
    orderId = order._id;
    salesInstanceId = order.salesInstanceId as Types.ObjectId;

    await SalesInstance.create({
      _id: salesInstanceId,
      businessId,
      salesPointId: salesPoint._id,
      dailyReferenceNumber: 1,
      guests: 2,
      salesInstanceStatus: "Occupied",
    });
    const batch = await createTestBatch({
      identificationCode: "261215tue4361",
      businessId,
      salesInstanceId,
    });
    await Order.updateOne({ _id: orderId }, { $set: { batchId: batch._id } });
  });

  it("applies a percentage discount, replaces the promotion, and records a staff-only reason", async () => {
    const app = await getTestApp();

    const response = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/manual-discount`,
      headers: testRequestHeaders("PATCH", managerAuth),
      payload: { discountPercentage: 25, reasonCode: "guestRecovery" },
    });

    expect(response.statusCode).toBe(200);
    expect(isJson(response)).toBe(true);
    expect(response.json()).toEqual({
      discountPercentage: 25,
      orderNetPrice: 60,
    });

    const stored = await Order.findById(orderId)
      .select("+billingReasonCode +billingReasonNote")
      .lean();
    expect(stored?.discountPercentage).toBe(25);
    expect(stored?.orderNetPrice).toBe(60);
    expect(stored?.orderGrossPrice).toBe(80);
    expect(stored?.promotionApplyed).toBeUndefined();
    expect(stored?.billingReasonCode).toBe("guestRecovery");
    expect(stored?.billingReasonNote).toBeUndefined();
    expect(stored?.billingStatus).toBe("Open");

    const detail = await injectWithRouteAuth(app, {
      method: "GET",
      url: `/api/v1/orders/${orderId}`,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json()).not.toHaveProperty("billingReasonCode");
    expect(detail.json()).not.toHaveProperty("billingReasonNote");
    expect(detail.json().orderNetPrice).toBe(60);
    expect(detail.json().discountPercentage).toBe(25);

    const list = await injectWithRouteAuth(app, {
      method: "GET",
      url: "/api/v1/orders",
    });
    const listed = list
      .json()
      .find((candidate: { _id: string }) => candidate._id === String(orderId));
    expect(listed).not.toHaveProperty("billingReasonCode");
    expect(listed).not.toHaveProperty("billingReasonNote");

    const instances = await injectWithRouteAuth(app, {
      method: "GET",
      url: "/api/v1/salesInstances",
    });
    const projected = instances
      .json()
      .flatMap(
        (instance: {
          batches?: Array<{ orders?: Array<Record<string, unknown>> }>;
        }) => instance.batches ?? [],
      )
      .flatMap(
        (batch: { orders?: Array<Record<string, unknown>> }) =>
          batch.orders ?? [],
      )
      .find(
        (candidate: Record<string, unknown>) =>
          String(candidate._id) === String(orderId),
      );
    expect(projected).toBeDefined();
    expect(projected).not.toHaveProperty("billingReasonCode");
    expect(projected).not.toHaveProperty("billingReasonNote");

    const entries = await AuditEntry.find({ "target.id": orderId }).lean();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.actKind).toBe("order.manualDiscount");
    expect(entries[0]?.actorKind).toBe("user");
    expect(String(entries[0]?.actorId)).toBe(String(managerUserId));
    expect(entries[0]?.target?.kind).toBe("Order");
    expect(String(entries[0]?.target?.id)).toBe(String(orderId));
    expect(String(entries[0]?.businessId)).toBe(String(businessId));
    expect(entries[0]?.payload).toEqual({
      reasonCode: "guestRecovery",
      discountPercentageBefore: 20,
      discountPercentageAfter: 25,
      orderNetPriceBefore: 64,
      orderNetPriceAfter: 60,
    });
  });

  it("refuses a missing, unknown, wrong-act, or retired reason and a note on any other code before writing", async () => {
    const app = await getTestApp();
    const cases = [
      {
        payload: { discountPercentage: 10 },
        detail: undefined,
        slug: "validation",
      },
      {
        payload: { discountPercentage: 10, reasonCode: "notAReason" },
        detail: "Unknown reason code for this act",
        slug: "bad-request",
      },
      {
        payload: { discountPercentage: 10, reasonCode: "wrongItem" },
        detail: "Unknown reason code for this act",
        slug: "bad-request",
      },
      {
        payload: { discountPercentage: 10, reasonCode: "retiredManualDiscount" },
        detail: "Reason code is retired",
        slug: "bad-request",
      },
      {
        payload: {
          discountPercentage: 10,
          reasonCode: "guestRecovery",
          reasonNote: "Not allowed",
        },
        detail: "A note is only allowed with the Other reason code",
        slug: "bad-request",
      },
    ];

    for (const candidate of cases) {
      const response = await injectWithRouteAuth(app, {
        method: "PATCH",
        url: `/api/v1/orders/${orderId}/manual-discount`,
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
    expect(stored?.orderNetPrice).toBe(64);
    expect(stored?.discountPercentage).toBe(20);
    expect(stored?.promotionApplyed).toBe("Lunch deal");
    expect(stored?.billingReasonCode).toBeUndefined();
    expect(await AuditEntry.countDocuments({ "target.id": orderId })).toBe(0);
  });

  it("refuses a percentage of 0 or above 100 as a validation problem and writes nothing", async () => {
    const app = await getTestApp();
    for (const discountPercentage of [0, -5, 100.01]) {
      const response = await injectWithRouteAuth(app, {
        method: "PATCH",
        url: `/api/v1/orders/${orderId}/manual-discount`,
        headers: testRequestHeaders("PATCH", managerAuth),
        payload: { discountPercentage, reasonCode: "guestRecovery" },
      });
      expectProblem(response, 400, "validation");
    }

    const stored = await Order.findById(orderId).lean();
    expect(stored?.orderNetPrice).toBe(64);
    expect(stored?.promotionApplyed).toBe("Lunch deal");
    expect(await AuditEntry.countDocuments({ "target.id": orderId })).toBe(0);
  });

  it("lets an admin and an Owner apply the discount", async () => {
    const app = await getTestApp();
    const admin = await createActor("admin");
    await createTestEmployeeMembership({
      businessId,
      userId: admin.user._id,
      roles: ["Admin"],
    });

    const asAdmin = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/manual-discount`,
      headers: testRequestHeaders("PATCH", admin.authorization),
      payload: { discountPercentage: 10, reasonCode: "managerDiscretion" },
    });
    expect(asAdmin.statusCode).toBe(200);
    expect(asAdmin.json().orderNetPrice).toBe(72);

    await Order.updateOne(
      { _id: orderId },
      { $set: { orderNetPrice: 64, discountPercentage: 20, promotionApplyed: "Lunch deal" } },
    );

    const asOwner = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/manual-discount`,
      headers: testRequestHeaders("PATCH", ownerAuth),
      payload: { discountPercentage: 100, reasonCode: "serviceRecovery" },
    });
    expect(asOwner.statusCode).toBe(200);
    expect(isJson(asOwner)).toBe(true);
    expect(asOwner.json()).toEqual({
      discountPercentage: 100,
      orderNetPrice: 0,
    });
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
        url: `/api/v1/orders/${orderId}/manual-discount`,
        headers: testRequestHeaders("PATCH", authorization),
        payload: { discountPercentage: 10, reasonCode: "guestRecovery" },
      });
      expectProblem(response, 403, "forbidden");
    }

    const stored = await Order.findById(orderId).lean();
    expect(stored?.orderNetPrice).toBe(64);
    expect(await AuditEntry.countDocuments({ "target.id": orderId })).toBe(0);
  });

  it("refuses a missing order and an order that is not open", async () => {
    const app = await getTestApp();
    const missing = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${new Types.ObjectId()}/manual-discount`,
      headers: testRequestHeaders("PATCH", managerAuth),
      payload: { discountPercentage: 10, reasonCode: "guestRecovery" },
    });
    expectProblem(missing, 404, "not-found");

    await Order.updateOne({ _id: orderId }, { $set: { deleted: true } });
    const deleted = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/manual-discount`,
      headers: testRequestHeaders("PATCH", managerAuth),
      payload: { discountPercentage: 10, reasonCode: "guestRecovery" },
    });
    expectProblem(deleted, 404, "not-found");
    await Order.updateOne(
      { _id: orderId },
      { $set: { deleted: false } },
    ).setOptions({ includeDeleted: true });

    for (const billingStatus of ["Paid", "Void", "Invitation"]) {
      await Order.updateOne({ _id: orderId }, { $set: { billingStatus } });
      const response = await injectWithRouteAuth(app, {
        method: "PATCH",
        url: `/api/v1/orders/${orderId}/manual-discount`,
        headers: testRequestHeaders("PATCH", managerAuth),
        payload: { discountPercentage: 10, reasonCode: "guestRecovery" },
      });
      expectProblem(response, 409, "conflict");
    }

    expect(await AuditEntry.countDocuments({ "target.id": orderId })).toBe(0);
  });

  it("returns 401 when the caller is not signed in", async () => {
    const app = await getTestApp();
    const response = await app.inject({
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/manual-discount`,
      payload: { discountPercentage: 10, reasonCode: "guestRecovery" },
    });
    expectProblem(response, 401, "unauthorized");
    expect(await AuditEntry.countDocuments({ "target.id": orderId })).toBe(0);
  });

  it("overwrites a prior discount with a new reason and a second audit entry", async () => {
    const app = await getTestApp();
    const first = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/manual-discount`,
      headers: testRequestHeaders("PATCH", managerAuth),
      payload: { discountPercentage: 25, reasonCode: "priceMatchMissingPromotion" },
    });
    expect(first.json().orderNetPrice).toBe(60);

    const second = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/manual-discount`,
      headers: testRequestHeaders("PATCH", managerAuth),
      payload: {
        discountPercentage: 50,
        reasonCode: "other",
        reasonNote: "  Guest asked  ",
      },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual({
      discountPercentage: 50,
      orderNetPrice: 40,
    });

    const stored = await Order.findById(orderId)
      .select("+billingReasonCode +billingReasonNote")
      .lean();
    expect(stored?.billingReasonCode).toBe("other");
    expect(stored?.billingReasonNote).toBe("Guest asked");
    expect(stored?.promotionApplyed).toBeUndefined();

    const third = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/manual-discount`,
      headers: testRequestHeaders("PATCH", managerAuth),
      payload: { discountPercentage: 10, reasonCode: "serviceRecovery" },
    });
    expect(third.json()).toEqual({
      discountPercentage: 10,
      orderNetPrice: 72,
    });
    const cleared = await Order.findById(orderId)
      .select("+billingReasonCode +billingReasonNote")
      .lean();
    expect(cleared?.billingReasonCode).toBe("serviceRecovery");
    expect(cleared?.billingReasonNote).toBeUndefined();

    const detail = await injectWithRouteAuth(app, {
      method: "GET",
      url: `/api/v1/orders/${orderId}`,
    });
    expect(detail.json()).not.toHaveProperty("billingReasonCode");
    expect(detail.json()).not.toHaveProperty("billingReasonNote");

    const entries = await AuditEntry.find({ "target.id": orderId })
      .sort({ occurredAt: 1 })
      .lean();
    expect(entries).toHaveLength(3);
    expect(entries.map((entry) => entry.actKind)).toEqual([
      "order.manualDiscount",
      "order.manualDiscount",
      "order.manualDiscount",
    ]);
    expect(entries[1]?.payload).toMatchObject({
      reasonCode: "other",
      reasonNote: "Guest asked",
      discountPercentageBefore: 25,
      discountPercentageAfter: 50,
      orderNetPriceBefore: 60,
      orderNetPriceAfter: 40,
    });
    expect(entries[2]?.payload).toMatchObject({
      reasonCode: "serviceRecovery",
      discountPercentageBefore: 50,
      discountPercentageAfter: 10,
      orderNetPriceBefore: 40,
      orderNetPriceAfter: 72,
    });
    expect(entries[2]?.payload).not.toHaveProperty("reasonNote");
  });

  it("refuses a manual discount while the work day is closed", async () => {
    const app = await getTestApp();
    await DailySalesReport.create({
      businessId,
      dailyReferenceNumber: 1,
      isDailyReportOpen: false,
      previouslyClosed: true,
      timeCountdownToClose: Date.now() + 86_400_000,
    });

    const response = await injectWithRouteAuth(app, {
      method: "PATCH",
      url: `/api/v1/orders/${orderId}/manual-discount`,
      headers: testRequestHeaders("PATCH", managerAuth),
      payload: { discountPercentage: 10, reasonCode: "guestRecovery" },
    });
    expectProblem(response, 409, "conflict");

    const stored = await Order.findById(orderId).lean();
    expect(stored?.orderNetPrice).toBe(64);
    expect(await AuditEntry.countDocuments({ "target.id": orderId })).toBe(0);
  });

  it("requires an Idempotency-Key and replays a manual-discount retry without applying it twice", async () => {
    const app = await getTestApp();
    const url = `/api/v1/orders/${orderId}/manual-discount`;
    const payload = { discountPercentage: 25, reasonCode: "guestRecovery" };

    const { first, initialState, stateAfterFirst } =
      await expectIdempotentReplay({
        inject: (options) => injectWithRouteAuth(app, options),
        request: { method: "PATCH", url, authorization: managerAuth, payload },
        key: "manual-discount-retry",
        expectedStatus: 200,
        differentPayload: {
          discountPercentage: 10,
          reasonCode: "serviceRecovery",
        },
        readState: async () => {
          const order = await Order.findById(orderId).lean();
          return {
            discountPercentage: order?.discountPercentage,
            orderNetPrice: order?.orderNetPrice,
            auditCount: await AuditEntry.countDocuments({
              "target.id": orderId,
            }),
          };
        },
      });

    expect(first.json()).toEqual({
      discountPercentage: 25,
      orderNetPrice: 60,
    });
    expect(initialState).toEqual({
      discountPercentage: 20,
      orderNetPrice: 64,
      auditCount: 0,
    });
    expect(stateAfterFirst).toEqual({
      discountPercentage: 25,
      orderNetPrice: 60,
      auditCount: 1,
    });
  });

  it("replays a committed manual discount after the first reply is lost", async () => {
    const app = await getTestApp();
    const url = `/api/v1/orders/${orderId}/manual-discount`;
    const payload = { discountPercentage: 25, reasonCode: "guestRecovery" };
    const key = "manual-discount-lost-reply";
    const headers = testRequestHeaders("PATCH", managerAuth, key);

    const lost = await injectWithRouteAuth(app, {
      method: "PATCH",
      url,
      headers: { ...headers, "x-test-fail-response": "1" },
      payload,
    });
    expect(lost.statusCode).toBe(500);
    expect((await Order.findById(orderId).lean())?.orderNetPrice).toBe(60);
    expect(await AuditEntry.countDocuments({ "target.id": orderId })).toBe(1);

    const retry = await injectWithRouteAuth(app, {
      method: "PATCH",
      url,
      headers,
      payload,
    });
    expect(retry.statusCode, retry.body).toBe(200);
    expect(retry.headers["idempotency-key"]).toBe(key);
    expect(retry.json()).toEqual({
      discountPercentage: 25,
      orderNetPrice: 60,
    });
    expect(await AuditEntry.countDocuments({ "target.id": orderId })).toBe(1);
  });
});
