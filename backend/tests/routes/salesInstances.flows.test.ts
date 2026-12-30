/**
 * SalesInstances flow regression tests — Task 12 (POS / QR self-order)
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { Types } from "mongoose";
import { getTestApp, generateTestToken, resetTestApp } from "../setup.ts";
import AttemptIdempotency from "../../src/models/attemptIdempotency.ts";
import Business from "../../src/models/business.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import SalesPoint from "../../src/models/salesPoint.ts";
import User from "../../src/models/user.ts";
import Employee from "../../src/models/employee.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import DailySalesReport from "../../src/models/dailySalesReport.ts";
import Promotion from "../../src/models/promotion.ts";
import {
  expectForbiddenDeclineReplay,
  expectIdempotentReplay,
  expectLostReplyReplay,
  markAttemptInFlight,
  testRequestHeaders,
} from "../helpers/idempotency.ts";
import { createTestBusiness } from "../helpers/fixtures.ts";

vi.mock("../../src/inventories/updateDynamicCountSupplierGood.ts", () => ({
  default: vi.fn(async () => true as const),
}));

// Synthetic retired codes prove the HTTP rejection without retiring a product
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

const allWeekDays = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const deliveryWindowsAllDays = [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
  dayOfWeek,
  windows: [{ openTime: "00:00", closeTime: "23:59" }],
}));

async function createEmployeeActor(
  businessId: Types.ObjectId,
  role: "Manager" | "Waiter",
) {
  const suffix = Math.random().toString(36).slice(2);
  const user = await User.create({
    personalDetails: {
      email: `${role}-${Date.now()}-${suffix}@t.com`,
      firstName: role,
      lastName: "Actor",
      phoneNumber: "555",
      birthDate: new Date("1990-01-01"),
      gender: "Man",
      nationality: "USA",
      address: addr,
      idNumber: "ID",
      idType: "Passport",
      username: role,
    },
    allUserRoles: [role],
  });
  const employee = await Employee.create({
    businessId,
    userId: user._id,
    allEmployeeRoles: [role],
    taxNumber: `TAX-${role}-${Date.now()}-${suffix}`,
    joinDate: new Date(),
    active: true,
    onDuty: true,
    vacationDaysPerYear: 20,
  });
  const token = await generateTestToken({
    id: user._id.toString(),
    email: user.personalDetails.email,
    type: "user",
    role,
  });
  return { user, employee, token };
}

const createManagerActor = (businessId: Types.ObjectId) =>
  createEmployeeActor(businessId, "Manager");

async function createCustomerActor() {
  const user = await User.create({
    personalDetails: {
      email: `cust-${Date.now()}-${Math.random().toString(36).slice(2)}@t.com`,
      firstName: "C",
      lastName: "U",
      phoneNumber: "556",
      birthDate: new Date("1990-01-01"),
      gender: "Man",
      nationality: "USA",
      address: addr,
      idNumber: "ID2",
      idType: "Passport",
      username: "cust",
    },
    allUserRoles: ["Customer"],
  });
  const token = await generateTestToken({
    id: user._id.toString(),
    email: user.personalDetails.email,
    type: "user",
    role: "Customer",
  });
  return { user, token };
}

type GuestPayTestCase = {
  app: Awaited<ReturnType<typeof getTestApp>>;
  businessId: Types.ObjectId;
  url: string;
  authorization: string;
  payload: Record<string, unknown>;
  differentPayload: Record<string, unknown>;
  key: string;
  message: string;
  alreadyProcessedMessage: string;
};

async function expectGuestPayReplay(params: GuestPayTestCase) {
  const readState = () =>
    SalesInstance.find({ businessId: params.businessId })
      .setOptions({ includeDeleted: true })
      .select("_id")
      .sort({ _id: 1 })
      .lean();
  const { first, retry, stateAfterFirst } = await expectIdempotentReplay({
    inject: (options) => params.app.inject(options),
    request: {
      method: "POST",
      url: params.url,
      authorization: params.authorization,
      payload: params.payload,
    },
    key: params.key,
    expectedStatus: 201,
    differentPayload: params.differentPayload,
    readState,
  });

  expect(first.json().message).toBe(params.message);
  expect(retry.json()).toEqual(first.json());
  expect(stateAfterFirst).toHaveLength(1);
  const sittingId = stateAfterFirst[0]?._id as Types.ObjectId;
  expect(first.json().salesInstanceId).toBe(String(sittingId));

  const keyedHeaders = {
    authorization: params.authorization,
    "Idempotency-Key": params.key,
  };

  // Once the rail's stored outcome is gone, a reused key with a different
  // payload still conflicts against the sitting's stored fingerprint.
  await AttemptIdempotency.deleteMany({ key: params.key });
  const differentAfterExpiry = await params.app.inject({
    method: "POST",
    url: params.url,
    headers: keyedHeaders,
    payload: params.differentPayload as Record<string, never>,
  });
  expect(differentAfterExpiry.statusCode, differentAfterExpiry.body).toBe(409);
  expect(JSON.parse(differentAfterExpiry.body).type).toBe(
    "https://restaurant-pos.app/errors/conflict",
  );
  expect(await readState()).toHaveLength(1);

  // The sitting's durable attempt identity still resolves the same-key retry
  // to the same sitting, including after soft delete.
  await SalesInstance.updateOne(
    { _id: sittingId },
    { $set: { deleted: true, deletedAt: new Date() } },
  );
  await AttemptIdempotency.deleteMany({ key: params.key });

  const fallback = await params.app.inject({
    method: "POST",
    url: params.url,
    headers: keyedHeaders,
    payload: params.payload as Record<string, never>,
  });
  expect(fallback.statusCode, fallback.body).toBe(200);
  const fallbackBody = fallback.json();
  expect(fallbackBody).toEqual({
    message: params.alreadyProcessedMessage,
    salesInstanceId: String(sittingId),
    ...(first.json().identificationCode !== undefined
      ? {
          identificationCode: first.json().identificationCode,
          orderIds: first.json().orderIds,
        }
      : {}),
  });
  expect(await readState()).toHaveLength(1);
}

async function expectGuestPayLostReply(
  params: Omit<GuestPayTestCase, "differentPayload" | "alreadyProcessedMessage">,
) {
  const { retry } = await expectLostReplyReplay({
    inject: (options) => params.app.inject(options),
    request: {
      method: "POST",
      url: params.url,
      authorization: params.authorization,
      payload: params.payload,
    },
    key: params.key,
    expectedStatus: 201,
    checkCommitted: async () => {
      expect(
        await SalesInstance.countDocuments({ businessId: params.businessId }),
      ).toBe(1);
    },
  });

  const sitting = await SalesInstance.findOne({ businessId: params.businessId })
    .select("_id")
    .lean();
  expect(retry.json().message).toBe(params.message);
  expect(retry.json().salesInstanceId).toBe(String(sitting?._id));
  expect(
    await SalesInstance.countDocuments({ businessId: params.businessId }),
  ).toBe(1);
}

describe("SalesInstances flows (Task 12)", () => {
  let app: Awaited<ReturnType<typeof getTestApp>>;
  let businessId: Types.ObjectId;
  let salesPointId: Types.ObjectId;
  let otherBusinessId: Types.ObjectId;
  let otherSalesPointId: Types.ObjectId;

  beforeEach(async () => {
    await resetTestApp();
    app = await getTestApp();
    const alwaysOpenHours = allWeekDays.map((_, dayOfWeek) => ({
      dayOfWeek,
      openTime: "00:00",
      closeTime: "23:59",
    }));
    const business = await createTestBusiness({
      tradeName: "Flow Biz",
      legalName: "Flow LLC",
      email: `flow-${Date.now()}@t.com`,
      phoneNumber: "1",
      taxNumber: `TAX-FLOW-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      currencyTrade: "USD",
      address: addr,
      acceptsDelivery: true,
      businessOpeningHours: alwaysOpenHours,
      deliveryOpeningWindows: deliveryWindowsAllDays,
    });
    businessId = business._id;

    const sp = await SalesPoint.create({
      businessId,
      salesPointName: "T1",
      salesPointType: "table",
    });
    salesPointId = sp._id;

    const otherBiz = await createTestBusiness({
      tradeName: "Foreign Biz",
      legalName: "Foreign LLC",
      email: `foreign-${Date.now()}@t.com`,
      phoneNumber: "2",
      taxNumber: `TAX-FOR-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      currencyTrade: "USD",
      address: addr,
    });
    otherBusinessId = otherBiz._id;
    const osp = await SalesPoint.create({
      businessId: otherBusinessId,
      salesPointName: "Foreign table",
      salesPointType: "table",
    });
    otherSalesPointId = osp._id;
  });

  describe("POST /api/v1/salesInstances (POS open)", () => {
    it("returns 404 when salesPointId is not in the given business", async () => {
      const { token } = await createManagerActor(businessId);

      const res = await app.inject({
        method: "POST",
        url: "/api/v1/salesInstances",
        headers: testRequestHeaders("POST", token),
        payload: {
          salesPointId: otherSalesPointId.toString(),
          guests: 2,
          businessId: businessId.toString(),
        },
      });

      expect(res.statusCode).toBe(404);
      const body = JSON.parse(res.body);
      expect(body.detail).toMatch(/does not belong to this business/i);
    });

    it("rejects a malformed salesPointId as a validation problem", async () => {
      const { token } = await createManagerActor(businessId);

      const res = await app.inject({
        method: "POST",
        url: "/api/v1/salesInstances",
        headers: testRequestHeaders("POST", token),
        payload: {
          salesPointId: "not-an-id",
          guests: 2,
          businessId: businessId.toString(),
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.headers["content-type"]).toContain(
        "application/problem+json",
      );
      const body = JSON.parse(res.body);
      expect(body.type).toBe("https://restaurant-pos.app/errors/validation");
      expect(body.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: "salesPointId" }),
        ]),
      );
    });
  });

  describe("PATCH /api/v1/salesInstances/:id/transferSalesPoint", () => {
    it("rejects an invalid salesPointId as a validation problem", async () => {
      const { token } = await createManagerActor(businessId);

      const res = await app.inject({
        method: "PATCH",
        url: `/api/v1/salesInstances/${salesPointId}/transferSalesPoint`,
        headers: testRequestHeaders("PATCH", token),
        payload: { salesPointId: "not-an-id" },
      });

      expect(res.statusCode).toBe(400);
      expect(res.headers["content-type"]).toContain(
        "application/problem+json",
      );
      const body = JSON.parse(res.body);
      expect(body.type).toBe("https://restaurant-pos.app/errors/validation");
      expect(body.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: "salesPointId" }),
        ]),
      );
    });

    it("requires an Idempotency-Key and replays the same-key tab move", async () => {
      const { user, token } = await createManagerActor(businessId);
      const target = await SalesPoint.create({
        businessId,
        salesPointName: "T2",
        salesPointType: "table",
      });
      const otherTarget = await SalesPoint.create({
        businessId,
        salesPointName: "T3",
        salesPointType: "table",
      });
      const tab = await SalesInstance.create({
        businessId,
        salesPointId,
        dailyReferenceNumber: 1,
        guests: 2,
        salesInstanceStatus: "Occupied",
        openedByUserId: user._id,
        openedAsRole: "employee",
        responsibleByUserId: user._id,
      });
      const url = `/api/v1/salesInstances/${tab._id}/transferSalesPoint`;
      const key = "move-tab-retry";
      const headers = testRequestHeaders("PATCH", token, key);
      const payload = { salesPointId: target._id.toString() };

      const missingKey = await app.inject({
        method: "PATCH",
        url,
        headers: { authorization: token },
        payload,
      });
      expect(missingKey.statusCode).toBe(400);
      expect((await SalesInstance.findById(tab._id).lean())?.salesPointId).toEqual(
        salesPointId,
      );

      const first = await app.inject({
        method: "PATCH",
        url,
        headers,
        payload,
      });
      expect(first.statusCode, first.body).toBe(200);
      expect(first.headers["idempotency-key"]).toBe(key);

      const retry = await app.inject({
        method: "PATCH",
        url,
        headers,
        payload,
      });
      expect(retry.statusCode, retry.body).toBe(200);
      expect(retry.json()).toEqual(first.json());
      expect(retry.headers["idempotency-key"]).toBe(key);
      expect((await SalesInstance.findById(tab._id).lean())?.salesPointId).toEqual(
        target._id,
      );

      const different = await app.inject({
        method: "PATCH",
        url,
        headers,
        payload: { salesPointId: otherTarget._id.toString() },
      });
      expect(different.statusCode).toBe(409);
      expect((await SalesInstance.findById(tab._id).lean())?.salesPointId).toEqual(
        target._id,
      );

      await markAttemptInFlight(key);
      const inFlight = await app.inject({
        method: "PATCH",
        url,
        headers,
        payload,
      });
      expect(inFlight.statusCode).toBe(409);
      expect(inFlight.json().type).toBe(
        "https://restaurant-pos.app/errors/idempotency-in-progress",
      );
      expect((await SalesInstance.findById(tab._id).lean())?.salesPointId).toEqual(
        target._id,
      );
    });
  });

  describe("POST .../selfOrderingLocation/:id/openTable", () => {
    it("returns 409 when employee open already exists for the point", async () => {
      const a = await createManagerActor(businessId);
      const b = await createManagerActor(businessId);

      const first = await app.inject({
        method: "POST",
        url: `/api/v1/salesInstances/selfOrderingLocation/${salesPointId}/openTable`,
        headers: testRequestHeaders("POST", a.token),
        payload: {
          businessId: businessId.toString(),
          guests: 2,
        },
      });
      expect(first.statusCode).toBe(201);

      const second = await app.inject({
        method: "POST",
        url: `/api/v1/salesInstances/selfOrderingLocation/${salesPointId}/openTable`,
        headers: testRequestHeaders("POST", b.token),
        payload: {
          businessId: businessId.toString(),
          guests: 2,
        },
      });

      expect(second.statusCode).toBe(409);
    });

    it("defaults guests to 1 when omitted", async () => {
      const { token } = await createManagerActor(businessId);

      const res = await app.inject({
        method: "POST",
        url: `/api/v1/salesInstances/selfOrderingLocation/${salesPointId}/openTable`,
        headers: testRequestHeaders("POST", token),
        payload: { businessId: businessId.toString() },
      });

      expect(res.statusCode, res.body).toBe(201);
      expect(JSON.parse(res.body).guests).toBe(1);
    });
  });

  describe("POST .../selfOrderingLocation/:id (customer self-order)", () => {
    let selfPointId: Types.ObjectId;
    let goodId: Types.ObjectId;

    beforeEach(async () => {
      const p = await SalesPoint.create({
        businessId,
        salesPointName: "QR",
        salesPointType: "table",
        selfOrdering: true,
      });
      selfPointId = p._id;

      const g = await BusinessGood.create({
        businessId,
        name: "Burger",
        keyword: "burger",
        mainCategory: "Food",
        onMenu: true,
        available: true,
        sellingPrice: 10,
        costPrice: 3,
      });
      goodId = g._id;

      // Open daily report so self-order skips createDailySalesReport (fewer transaction locks on DailySalesReport in CI).
      const dailyReferenceNumber =
        Math.floor(Date.now() * 1000) + (Math.random() * 10000 | 0);
      await DailySalesReport.create({
        businessId,
        dailyReferenceNumber,
        isDailyReportOpen: true,
        timeCountdownToClose: Date.now() + 86400000,
        employeesDailySalesReport: [],
        selfOrderingSalesReport: [],
      });
    });

    const paymentPayload = (net = 10) => ({
      businessId: businessId.toString(),
      ordersArr: [
        {
          businessGoodId: goodId.toString(),
          orderGrossPrice: 10,
          orderNetPrice: net,
          orderCostPrice: 3,
        },
      ],
      paymentMethodArr: [
        {
          paymentMethodType: "Cash",
          methodBranch: "Cash",
          methodSalesTotal: net,
        },
      ],
    });

    it("returns 403 when an on-duty employee scans the customer QR", async () => {
      const { token } = await createManagerActor(businessId);

      const res = await app.inject({
        method: "POST",
        url: `/api/v1/salesInstances/selfOrderingLocation/${selfPointId}`,
        headers: testRequestHeaders("POST", token),
        payload: paymentPayload(),
      });

      expect(res.statusCode).toBe(403);
      expect(res.headers["content-type"]).toContain(
        "application/problem+json",
      );
      const body = JSON.parse(res.body);
      expect(body.type).toBe("https://restaurant-pos.app/errors/forbidden");
      expect(body.detail).toMatch(/employees cannot start customer self-order/i);
    });

    it("returns 409 when staff already has an employee-open instance on the table", async () => {
      const mgr = await createManagerActor(businessId);
      const cust = await createCustomerActor();

      const openRes = await app.inject({
        method: "POST",
        url: "/api/v1/salesInstances",
        headers: testRequestHeaders("POST", mgr.token),
        payload: {
          salesPointId: selfPointId.toString(),
          guests: 2,
          businessId: businessId.toString(),
        },
      });
      expect(openRes.statusCode).toBe(201);

      const res = await app.inject({
        method: "POST",
        url: `/api/v1/salesInstances/selfOrderingLocation/${selfPointId}`,
        headers: testRequestHeaders("POST", cust.token),
        payload: paymentPayload(),
      });

      expect(res.statusCode).toBe(409);
    });

    it("accepts a self-order that applies a promotion (server-generated discount is not client-settable)", async () => {
      const { token } = await createCustomerActor();

      await Promotion.create({
        businessId,
        promotionName: "Self half off",
        promotionPeriod: {
          start: new Date(Date.now() - 86400000),
          end: new Date(Date.now() + 86400000),
        },
        weekDays: [...allWeekDays],
        activePromotion: true,
        promotionType: { discountPercent: 50 },
        applyToDelivery: false,
        businessGoodsToApplyIds: [goodId],
      });

      const res = await app.inject({
        method: "POST",
        url: `/api/v1/salesInstances/selfOrderingLocation/${selfPointId}`,
        headers: testRequestHeaders("POST", token),
        payload: {
          businessId: businessId.toString(),
          ordersArr: [
            {
              businessGoodId: goodId.toString(),
              orderGrossPrice: 10,
              orderNetPrice: 5,
              orderCostPrice: 3,
              promotionApplyed: "Self half off",
            },
          ],
          paymentMethodArr: [
            {
              paymentMethodType: "Cash",
              methodBranch: "Cash",
              methodSalesTotal: 5,
            },
          ],
        },
      });

      expect(res.statusCode, res.body).toBe(201);
    });

    it("returns the batch identification code and order set for a created self-order", async () => {
      const { token } = await createCustomerActor();

      const res = await app.inject({
        method: "POST",
        url: `/api/v1/salesInstances/selfOrderingLocation/${selfPointId}`,
        headers: testRequestHeaders("POST", token),
        payload: paymentPayload(),
      });

      expect(res.statusCode, res.body).toBe(201);
      expect(res.headers["content-type"]).toContain("application/json");
      const body = JSON.parse(res.body);
      expect(body.message).toBe("Customer self ordering created");
      expect(body.salesInstanceId).toBeDefined();
      expect(body.identificationCode).toMatch(/^\d{6}[a-z]{3}\d{4}$/);
      expect(body.orderIds).toHaveLength(1);
    });

    it("rejects a client paymentId on self-order pay", async () => {
      const { token } = await createCustomerActor();

      const res = await app.inject({
        method: "POST",
        url: `/api/v1/salesInstances/selfOrderingLocation/${selfPointId}`,
        headers: testRequestHeaders("POST", token),
        payload: { ...paymentPayload(), paymentId: "pay-client-supplied" },
      });

      expect(res.statusCode).toBe(400);
      const body = JSON.parse(res.body);
      expect(body.type).toBe("https://restaurant-pos.app/errors/validation");
      expect(JSON.stringify(body.errors)).toContain("paymentId");
      expect(await SalesInstance.countDocuments({ businessId })).toBe(0);
    });

    it("requires an Idempotency-Key and replays a same-key self-order retry without creating a second sitting", async () => {
      const { token } = await createCustomerActor();
      await expectGuestPayReplay({
        app,
        businessId,
        url: `/api/v1/salesInstances/selfOrderingLocation/${selfPointId}`,
        authorization: token,
        payload: paymentPayload(),
        differentPayload: paymentPayload(20),
        key: "self-order-create-retry",
        message: "Customer self ordering created",
        alreadyProcessedMessage:
          "Self-order already processed for this payment.",
      });
    });

    it("replays a committed self-order after the first reply is lost", async () => {
      const { token } = await createCustomerActor();
      await expectGuestPayLostReply({
        app,
        businessId,
        url: `/api/v1/salesInstances/selfOrderingLocation/${selfPointId}`,
        authorization: token,
        payload: paymentPayload(),
        key: "self-order-lost-reply",
        message: "Customer self ordering created",
      });
    });

    it("stores and replays a business-closed decline unchanged", async () => {
      const { token } = await createCustomerActor();
      const url = `/api/v1/salesInstances/selfOrderingLocation/${selfPointId}`;
      const closedHours = allWeekDays.map((_, dayOfWeek) => ({
        dayOfWeek,
        openTime: "00:00",
        closeTime: "00:00",
      }));
      const openHours = allWeekDays.map((_, dayOfWeek) => ({
        dayOfWeek,
        openTime: "00:00",
        closeTime: "23:59",
      }));

      await Business.updateOne(
        { _id: businessId },
        { $set: { businessOpeningHours: closedHours } },
      );
      await expectForbiddenDeclineReplay({
        inject: (options) => app.inject(options),
        request: {
          method: "POST",
          url,
          authorization: token,
          payload: paymentPayload(),
        },
        key: "self-order-business-closed-once",
        expectedDetail: /closed for service/i,
        beforeReplay: async () => {
          expect(await SalesInstance.countDocuments({ businessId })).toBe(0);
          await Business.updateOne(
            { _id: businessId },
            { $set: { businessOpeningHours: openHours } },
          );
        },
      });
      expect(await SalesInstance.countDocuments({ businessId })).toBe(0);

      const newAttempt = await app.inject({
        method: "POST",
        url,
        headers: testRequestHeaders("POST", token, "self-order-after-closed"),
        payload: paymentPayload(),
      });
      expect(newAttempt.statusCode, newAttempt.body).toBe(201);
      expect(await SalesInstance.countDocuments({ businessId })).toBe(1);
    });
  });

  describe("POST /api/v1/salesInstances/delivery", () => {
    let goodId: Types.ObjectId;

    beforeEach(async () => {
      await SalesPoint.create({
        businessId,
        salesPointName: "Delivery",
        salesPointType: "delivery",
      });
      const good = await BusinessGood.create({
        businessId,
        name: "Delivery Burger",
        keyword: "delivery-burger",
        mainCategory: "Food",
        onMenu: true,
        available: true,
        sellingPrice: 10,
        costPrice: 3,
      });
      goodId = good._id;
      const dailyReferenceNumber =
        Math.floor(Date.now() * 1000) + ((Math.random() * 10000) | 0);
      await DailySalesReport.create({
        businessId,
        dailyReferenceNumber,
        isDailyReportOpen: true,
        timeCountdownToClose: Date.now() + 86400000,
        employeesDailySalesReport: [],
        selfOrderingSalesReport: [],
      });
    });

    const deliveryPayload = (net = 10) => ({
      businessId: businessId.toString(),
      ordersArr: [
        {
          businessGoodId: goodId.toString(),
          orderGrossPrice: 10,
          orderNetPrice: net,
          orderCostPrice: 3,
        },
      ],
      paymentMethodArr: [
        {
          paymentMethodType: "Cash",
          methodBranch: "Cash",
          methodSalesTotal: net,
        },
      ],
    });

    it("rejects a client paymentId on delivery pay", async () => {
      const { token } = await createCustomerActor();

      const res = await app.inject({
        method: "POST",
        url: "/api/v1/salesInstances/delivery",
        headers: testRequestHeaders("POST", token),
        payload: { ...deliveryPayload(), paymentId: "pay-client-supplied" },
      });

      expect(res.statusCode).toBe(400);
      const body = JSON.parse(res.body);
      expect(body.type).toBe("https://restaurant-pos.app/errors/validation");
      expect(JSON.stringify(body.errors)).toContain("paymentId");
      expect(await SalesInstance.countDocuments({ businessId })).toBe(0);
    });

    it("requires an Idempotency-Key and replays a same-key delivery retry without creating a second sitting", async () => {
      const { token } = await createCustomerActor();
      await expectGuestPayReplay({
        app,
        businessId,
        url: "/api/v1/salesInstances/delivery",
        authorization: token,
        payload: deliveryPayload(),
        differentPayload: deliveryPayload(20),
        key: "delivery-create-retry",
        message: "Delivery order created successfully.",
        alreadyProcessedMessage:
          "Delivery order already processed for this payment.",
      });
    });

    it("scopes the same Idempotency-Key to each pay route", async () => {
      const { token } = await createCustomerActor();
      const selfPoint = await SalesPoint.create({
        businessId,
        salesPointName: "QR",
        salesPointType: "table",
        selfOrdering: true,
      });
      const key = "shared-key-across-routes";

      const selfOrder = await app.inject({
        method: "POST",
        url: `/api/v1/salesInstances/selfOrderingLocation/${selfPoint._id}`,
        headers: testRequestHeaders("POST", token, key),
        payload: deliveryPayload(),
      });
      expect(selfOrder.statusCode, selfOrder.body).toBe(201);

      const delivery = await app.inject({
        method: "POST",
        url: "/api/v1/salesInstances/delivery",
        headers: testRequestHeaders("POST", token, key),
        payload: deliveryPayload(),
      });
      expect(delivery.statusCode, delivery.body).toBe(201);
      expect(await SalesInstance.countDocuments({ businessId })).toBe(2);
    });

    it("replays a committed delivery after the first reply is lost", async () => {
      const { token } = await createCustomerActor();
      await expectGuestPayLostReply({
        app,
        businessId,
        url: "/api/v1/salesInstances/delivery",
        authorization: token,
        payload: deliveryPayload(),
        key: "delivery-lost-reply",
        message: "Delivery order created successfully.",
      });
    });

    it("stores and replays a delivery-unavailable decline unchanged", async () => {
      const { token } = await createCustomerActor();
      const url = "/api/v1/salesInstances/delivery";

      await Business.updateOne(
        { _id: businessId },
        { $set: { deliveryOpeningWindows: [] } },
      );
      await expectForbiddenDeclineReplay({
        inject: (options) => app.inject(options),
        request: {
          method: "POST",
          url,
          authorization: token,
          payload: deliveryPayload(),
        },
        key: "delivery-unavailable-once",
        expectedDetail: /unavailable/i,
        beforeReplay: async () => {
          expect(await SalesInstance.countDocuments({ businessId })).toBe(0);
          await Business.updateOne(
            { _id: businessId },
            { $set: { deliveryOpeningWindows: deliveryWindowsAllDays } },
          );
        },
      });
      expect(await SalesInstance.countDocuments({ businessId })).toBe(0);

      const newAttempt = await app.inject({
        method: "POST",
        url,
        headers: testRequestHeaders("POST", token, "delivery-after-closed"),
        payload: deliveryPayload(),
      });
      expect(newAttempt.statusCode, newAttempt.body).toBe(201);
      expect(await SalesInstance.countDocuments({ businessId })).toBe(1);
    });
  });






  describe("flow DTO validation (problem details)", () => {
    const expectValidationProblem = (res: {
      statusCode: number;
      headers: Record<string, unknown>;
      body: string;
    }) => {
      expect(res.statusCode).toBe(400);
      expect(res.headers["content-type"]).toContain(
        "application/problem+json",
      );
      const body = JSON.parse(res.body);
      expect(body.type).toBe("https://restaurant-pos.app/errors/validation");
      expect(body.status).toBe(400);
      expect(Array.isArray(body.errors)).toBe(true);
      return body;
    };

    const validOrderLine = () => ({
      businessGoodId: salesPointId.toString(),
      orderGrossPrice: 1,
      orderNetPrice: 1,
      orderCostPrice: 1,
    });

    const validPaymentLine = () => ({
      paymentMethodType: "Cash",
      methodBranch: "Cash",
      methodSalesTotal: 1,
    });

    it("rejects a delivery body carrying a client paymentId", async () => {
      const { token } = await createCustomerActor();

      const res = await app.inject({
        method: "POST",
        url: "/api/v1/salesInstances/delivery",
        headers: testRequestHeaders("POST", token),
        payload: {
          businessId: businessId.toString(),
          ordersArr: [validOrderLine()],
          paymentMethodArr: [validPaymentLine()],
          paymentId: "pay-client",
        },
      });

      const body = expectValidationProblem(res);
      expect(JSON.stringify(body.errors)).toContain("paymentId");
    });

    it("rejects a self-order body carrying a client paymentId", async () => {
      const { token } = await createCustomerActor();

      const res = await app.inject({
        method: "POST",
        url: `/api/v1/salesInstances/selfOrderingLocation/${salesPointId}`,
        headers: testRequestHeaders("POST", token),
        payload: {
          businessId: businessId.toString(),
          ordersArr: [validOrderLine()],
          paymentMethodArr: [validPaymentLine()],
          paymentId: "pay-client",
        },
      });

      const body = expectValidationProblem(res);
      expect(JSON.stringify(body.errors)).toContain("paymentId");
    });

    it("rejects a delivery body with a malformed order id", async () => {
      const { token } = await createCustomerActor();

      const res = await app.inject({
        method: "POST",
        url: "/api/v1/salesInstances/delivery",
        headers: testRequestHeaders("POST", token),
        payload: {
          businessId: businessId.toString(),
          ordersArr: [{ ...validOrderLine(), businessGoodId: "not-an-id" }],
          paymentMethodArr: [validPaymentLine()],
        },
      });

      const body = expectValidationProblem(res);
      expect(body.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: "ordersArr.0.businessGoodId" }),
        ]),
      );
    });

    it("rejects a delivery body carrying a server-owned field", async () => {
      const { token } = await createCustomerActor();

      const res = await app.inject({
        method: "POST",
        url: "/api/v1/salesInstances/delivery",
        headers: testRequestHeaders("POST", token),
        payload: {
          businessId: businessId.toString(),
          ordersArr: [validOrderLine()],
          paymentMethodArr: [validPaymentLine()],
          openedByUserId: businessId.toString(),
        },
      });

      expectValidationProblem(res);
    });

    it("rejects a self-order body missing ordersArr", async () => {
      const { token } = await createCustomerActor();

      const res = await app.inject({
        method: "POST",
        url: `/api/v1/salesInstances/selfOrderingLocation/${salesPointId}`,
        headers: testRequestHeaders("POST", token),
        payload: {
          businessId: businessId.toString(),
          paymentMethodArr: [validPaymentLine()],
        },
      });

      const body = expectValidationProblem(res);
      expect(body.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: "ordersArr" }),
        ]),
      );
    });

    it("rejects a non-ObjectId selfOrderingLocationId param", async () => {
      const { token } = await createCustomerActor();

      const res = await app.inject({
        method: "POST",
        url: "/api/v1/salesInstances/selfOrderingLocation/not-an-id",
        headers: testRequestHeaders("POST", token),
        payload: {
          businessId: businessId.toString(),
          ordersArr: [validOrderLine()],
          paymentMethodArr: [validPaymentLine()],
        },
      });

      const body = expectValidationProblem(res);
      expect(body.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: "selfOrderingLocationId" }),
        ]),
      );
    });

    it("rejects an openTable body with a malformed businessId", async () => {
      const { token } = await createManagerActor(businessId);

      const res = await app.inject({
        method: "POST",
        url: `/api/v1/salesInstances/selfOrderingLocation/${salesPointId}/openTable`,
        headers: testRequestHeaders("POST", token),
        payload: {
          businessId: "not-an-id",
          guests: 2,
        },
      });

      const body = expectValidationProblem(res);
      expect(body.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: "businessId" }),
        ]),
      );
    });
  });
});
