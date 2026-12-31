/**
 * Phase 3.8 (#423) — work-day anchor, auto-open on first send / self-service
 * pay-to-commit, business-local report reads, legacy fallback, and access.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { Types } from "mongoose";

import { getTestApp, generateTestToken } from "../setup.ts";
import { testRequestHeaders } from "../helpers/idempotency.ts";
import {
  createTestBusiness,
  createTestEmployeeMembership,
  createTestOwnerCompany,
} from "../helpers/fixtures.ts";
import {
  resolveWorkDayAnchor,
} from "../../src/dailySalesReports/workDay.ts";
import { resolveVenueWorkDay } from "../../src/utils/timezoneResolver.ts";
import DailySalesReport from "../../src/models/dailySalesReport.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import SalesPoint from "../../src/models/salesPoint.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import User from "../../src/models/user.ts";

vi.mock("../../src/inventories/updateDynamicCountSupplierGood.ts", () => ({
  default: vi.fn(async () => true as const),
}));

const addr = {
  country: "USA",
  state: "CA",
  city: "Los Angeles",
  street: "Main St",
  buildingNumber: "123",
  postCode: "90001",
};

async function makeBusiness(overrides: Record<string, unknown> = {}) {
  const unique = new Types.ObjectId().toString();
  return createTestBusiness({
    tradeName: `Workday-${unique}`,
    legalName: `Workday LLC ${unique}`,
    email: `workday-${unique}@restaurant.com`,
    phoneNumber: "1234567890",
    taxNumber: `TAX-${unique}`,
    currencyTrade: "USD",
    address: addr,
    ...overrides,
  });
}

const allDays = [0, 1, 2, 3, 4, 5, 6];
const alwaysOpenHours = allDays.map((dayOfWeek) => ({
  dayOfWeek,
  openTime: "00:00",
  closeTime: "23:59",
}));
const deliveryWindowsAllDays = allDays.map((dayOfWeek) => ({
  dayOfWeek,
  windows: [{ openTime: "00:00", closeTime: "23:59" }],
}));

async function makeActor(
  businessId: Types.ObjectId,
  role: string,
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

async function makeCustomer() {
  const unique = new Types.ObjectId().toString();
  const user = await User.create({
    personalDetails: {
      email: `customer-${unique}@test.com`,
      firstName: "C",
      lastName: "U",
      username: `customer-${unique}`,
    },
  });
  const auth = await generateTestToken({
    id: String(user._id),
    email: user.personalDetails.email,
    type: "user",
    role: "Customer",
  });
  return { userId: user._id, auth };
}

async function openStaffTab(
  app: Awaited<ReturnType<typeof getTestApp>>,
  token: string,
  businessId: Types.ObjectId,
  salesPointId: Types.ObjectId,
) {
  return app.inject({
    method: "POST",
    url: "/api/v1/salesInstances",
    headers: testRequestHeaders("POST", token),
    payload: {
      salesPointId: salesPointId.toString(),
      guests: 2,
      businessId: businessId.toString(),
      clientName: "Ada",
    },
  });
}

async function createDraft(
  app: Awaited<ReturnType<typeof getTestApp>>,
  token: string,
  params: {
    businessId: Types.ObjectId;
    salesInstanceId: Types.ObjectId;
    businessGoodId: Types.ObjectId;
  },
) {
  return app.inject({
    method: "POST",
    url: "/api/v1/orders",
    headers: testRequestHeaders("POST", token),
    payload: {
      salesInstanceId: params.salesInstanceId.toString(),
      businessId: params.businessId.toString(),
      businessGoodId: params.businessGoodId.toString(),
      orderGrossPrice: 10,
      orderNetPrice: 10,
      orderCostPrice: 3,
    },
  });
}

async function sendBatch(
  app: Awaited<ReturnType<typeof getTestApp>>,
  token: string,
  orderId: Types.ObjectId,
) {
  return app.inject({
    method: "POST",
    url: "/api/v1/batches",
    headers: testRequestHeaders("POST", token),
    payload: { orderIds: [orderId.toString()] },
  });
}

const expectProblem = (
  response: {
    statusCode: number;
    headers: Record<string, unknown>;
    body?: string;
    json: () => { type?: string; status?: number; detail?: string };
  },
  status: number,
  typeSlug: string,
) => {
  expect(response.statusCode, response.body).toBe(status);
  expect(String(response.headers["content-type"])).toContain(
    "application/problem+json",
  );
  const body = response.json();
  expect(body.type).toBe(`https://restaurant-pos.app/errors/${typeSlug}`);
  expect(body.status).toBe(status);
  return body;
};

describe("Work-day anchor and daily report auto-open (#423)", () => {
  let app: Awaited<ReturnType<typeof getTestApp>>;

  beforeEach(async () => {
    app = await getTestApp();
  });

  it("resolves business-local work days across DST and falls back to UTC", () => {
    // 2026-03-08 starts DST in New York at 02:00 local (07:00Z).
    expect(
      resolveVenueWorkDay(
        new Date("2026-03-08T06:30:00.000Z"),
        "America/New_York",
      ),
    ).toBe("2026-03-08");
    expect(
      resolveVenueWorkDay(
        new Date("2026-03-08T07:30:00.000Z"),
        "America/New_York",
      ),
    ).toBe("2026-03-08");
    expect(
      resolveVenueWorkDay(
        new Date("2026-03-09T03:30:00.000Z"),
        "America/New_York",
      ),
    ).toBe("2026-03-08");
    expect(
      resolveVenueWorkDay(
        new Date("2026-03-09T04:30:00.000Z"),
        "America/New_York",
      ),
    ).toBe("2026-03-09");
    expect(
      resolveVenueWorkDay(
        new Date("2026-10-11T20:00:00.000Z"),
        "Not/AZone",
      ),
    ).toBe("2026-10-11");
  });

  it("stamps open instances without creating a report, and first send opens one report", async () => {
    const business = await makeBusiness({
      timezone: "Asia/Tokyo",
      currencyTrade: "USD",
      address: addr,
    });
    const businessId = business._id as Types.ObjectId;
    const waiter = await makeActor(businessId, "Manager");
    const point = await SalesPoint.create({
      businessId,
      salesPointName: "T1",
      salesPointType: "table",
      selfOrdering: false,
      qrCode: "a".repeat(64),
    });
    const good = await BusinessGood.create({
      businessId,
      name: "Burger",
      keyword: "burger",
      mainCategory: "Food",
      onMenu: true,
      available: true,
      sellingPrice: 10,
      costPrice: 3,
    });

    const opened = await openStaffTab(
      app,
      waiter.auth,
      businessId,
      point._id,
    );
    expect(opened.statusCode, opened.body).toBe(201);

    const instance = await SalesInstance.findOne({ salesPointId: point._id })
      .lean<{
        _id: Types.ObjectId;
        workDay?: string;
        dailyReferenceNumber?: number;
      }>();
    expect(instance?.workDay).toBe(
      resolveVenueWorkDay(new Date(), "Asia/Tokyo"),
    );
    expect(typeof instance?.dailyReferenceNumber).toBe("number");
    expect(
      await DailySalesReport.countDocuments({ businessId }),
    ).toBe(0);

    // QR open stamps the same server-owned anchor without opening a report.
    const qrPoint = await SalesPoint.create({
      businessId,
      salesPointName: "QR T3",
      salesPointType: "table",
      selfOrdering: true,
      qrCode: "q".repeat(64),
    });
    const qrOpened = await app.inject({
      method: "POST",
      url: `/api/v1/salesInstances/selfOrderingLocation/${qrPoint._id}/openTable`,
      headers: testRequestHeaders("POST", waiter.auth),
      payload: {
        businessId: businessId.toString(),
        guests: 2,
        clientName: "Bea",
      },
    });
    expect(qrOpened.statusCode, qrOpened.body).toBe(201);
    const qrInstance = await SalesInstance.findOne({
      salesPointId: qrPoint._id,
    }).lean<{ workDay?: string; dailyReferenceNumber?: number }>();
    expect(qrInstance?.workDay).toBe(instance?.workDay);
    expect(qrInstance?.dailyReferenceNumber).toBe(
      instance?.dailyReferenceNumber,
    );
    expect(await DailySalesReport.countDocuments({ businessId })).toBe(0);

    const anchor = await resolveWorkDayAnchor({ businessId });
    expect(anchor.workDay).toBe(instance?.workDay);
    expect(anchor.dailyReferenceNumber).toBe(instance?.dailyReferenceNumber);

    const draft = await createDraft(app, waiter.auth, {
      businessId,
      salesInstanceId: instance!._id,
      businessGoodId: good._id,
    });
    expect(draft.statusCode, draft.body).toBe(201);
    const draftId = new Types.ObjectId(draft.json()._id);

    const sent = await sendBatch(app, waiter.auth, draftId);
    expect(sent.statusCode, sent.body).toBe(201);

    const reports = await DailySalesReport.find({ businessId }).lean();
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      workDay: instance?.workDay,
      dailyReferenceNumber: instance?.dailyReferenceNumber,
      isDailyReportOpen: true,
    });
    const reportId = String(reports[0]._id);

    // Later send reuses the same report.
    const secondDraft = await createDraft(app, waiter.auth, {
      businessId,
      salesInstanceId: instance!._id,
      businessGoodId: good._id,
    });
    expect(secondDraft.statusCode, secondDraft.body).toBe(201);
    const secondSent = await sendBatch(
      app,
      waiter.auth,
      new Types.ObjectId(secondDraft.json()._id),
    );
    expect(secondSent.statusCode, secondSent.body).toBe(201);
    expect(await DailySalesReport.countDocuments({ businessId })).toBe(1);

    // Another instance on the same work day uses the same anchor and report.
    const point2 = await SalesPoint.create({
      businessId,
      salesPointName: "T2",
      salesPointType: "table",
      selfOrdering: false,
      qrCode: "b".repeat(64),
    });
    expect(
      (await openStaffTab(app, waiter.auth, businessId, point2._id))
        .statusCode,
    ).toBe(201);
    const instance2 = await SalesInstance.findOne({
      salesPointId: point2._id,
    }).lean<{ _id: Types.ObjectId; workDay?: string; dailyReferenceNumber?: number }>();
    expect(instance2?.workDay).toBe(instance?.workDay);
    expect(instance2?.dailyReferenceNumber).toBe(instance?.dailyReferenceNumber);
    const draft2 = await createDraft(app, waiter.auth, {
      businessId,
      salesInstanceId: instance2!._id,
      businessGoodId: good._id,
    });
    expect(
      (
        await sendBatch(
          app,
          waiter.auth,
          new Types.ObjectId(draft2.json()._id),
        )
      ).statusCode,
    ).toBe(201);
    const reportsAfter = await DailySalesReport.find({ businessId }).lean();
    expect(reportsAfter).toHaveLength(1);
    expect(String(reportsAfter[0]._id)).toBe(reportId);
  });

  it("keeps late service on the day the instance opened and leaves a prior closed report untouched", async () => {
    const business = await makeBusiness({
      timezone: "UTC",
      currencyTrade: "USD",
      address: addr,
    });
    const businessId = business._id as Types.ObjectId;
    const waiter = await makeActor(businessId, "Manager");
    const point = await SalesPoint.create({
      businessId,
      salesPointName: "Late",
      salesPointType: "table",
      selfOrdering: false,
      qrCode: "c".repeat(64),
    });
    const good = await BusinessGood.create({
      businessId,
      name: "Late Burger",
      keyword: "late-burger",
      mainCategory: "Food",
      onMenu: true,
      available: true,
      sellingPrice: 10,
      costPrice: 3,
    });

    const priorClosed = await DailySalesReport.create({
      businessId,
      workDay: "2020-01-01",
      dailyReferenceNumber: 20200101,
      isDailyReportOpen: false,
      dailyNetPaidAmount: 42,
    });

    const opened = await openStaffTab(
      app,
      waiter.auth,
      businessId,
      point._id,
    );
    expect(opened.statusCode, opened.body).toBe(201);
    const instance = await SalesInstance.findOne({ salesPointId: point._id });
    expect(instance).not.toBeNull();

    // Simulate an instance opened on an earlier work day whose first send
    // happens after midnight.
    await SalesInstance.updateOne(
      { _id: instance!._id },
      { $set: { workDay: "2020-01-02", dailyReferenceNumber: 20200102 } },
    );
    const draft = await createDraft(app, waiter.auth, {
      businessId,
      salesInstanceId: instance!._id,
      businessGoodId: good._id,
    });
    expect(draft.statusCode, draft.body).toBe(201);
    const sent = await sendBatch(
      app,
      waiter.auth,
      new Types.ObjectId(draft.json()._id),
    );
    expect(sent.statusCode, sent.body).toBe(201);

    const oldDay = await DailySalesReport.findOne({
      businessId,
      workDay: "2020-01-02",
    }).lean();
    expect(oldDay).toMatchObject({
      workDay: "2020-01-02",
    });
    const priorAfter = await DailySalesReport.findById(priorClosed._id).lean();
    expect(priorAfter).toMatchObject({
      workDay: "2020-01-01",
      dailyReferenceNumber: 20200101,
      isDailyReportOpen: false,
      dailyNetPaidAmount: 42,
    });
  });

  it("opens the work-day report on first successful self-service pay-to-commit", async () => {
    const business = await makeBusiness({
      timezone: "America/New_York",
      currencyTrade: "USD",
      address: addr,
      acceptsDelivery: true,
      businessOpeningHours: alwaysOpenHours,
      deliveryOpeningWindows: deliveryWindowsAllDays,
    });
    const businessId = business._id as Types.ObjectId;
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
    const customer = await makeCustomer();
    const payload = (net = 10, paid = net) => ({
      businessId: businessId.toString(),
      ordersArr: [
        {
          businessGoodId: good._id.toString(),
          orderGrossPrice: 10,
          orderNetPrice: net,
          orderCostPrice: 3,
        },
      ],
      paymentMethodArr: [
        {
          paymentMethodType: "Cash",
          methodBranch: "Cash",
          methodSalesTotal: paid,
        },
      ],
    });

    const underpaid = await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances/delivery",
      headers: testRequestHeaders("POST", customer.auth),
      payload: payload(10, 5),
    });
    expect(underpaid.statusCode).toBe(400);
    expect(await DailySalesReport.countDocuments({ businessId })).toBe(0);

    const paid = await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances/delivery",
      headers: testRequestHeaders("POST", customer.auth),
      payload: payload(),
    });
    expect(paid.statusCode, paid.body).toBe(201);
    const sitting = await SalesInstance.findOne({
      businessId,
      openedAsRole: "customer",
    }).lean<{ workDay?: string; dailyReferenceNumber?: number }>();
    expect(sitting?.workDay).toBe(
      resolveVenueWorkDay(new Date(), "America/New_York"),
    );
    const reports = await DailySalesReport.find({ businessId }).lean();
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      workDay: sitting?.workDay,
      dailyReferenceNumber: sitting?.dailyReferenceNumber,
      isDailyReportOpen: true,
    });

    const selfPoint = await SalesPoint.create({
      businessId,
      salesPointName: "Self QR",
      salesPointType: "table",
      selfOrdering: true,
      qrCode: "s".repeat(64),
    });
    const selfOrder = await app.inject({
      method: "POST",
      url: `/api/v1/salesInstances/selfOrderingLocation/${selfPoint._id}`,
      headers: testRequestHeaders("POST", customer.auth),
      payload: payload(),
    });
    expect(selfOrder.statusCode, selfOrder.body).toBe(201);
    const selfSitting = await SalesInstance.findOne({
      businessId,
      salesPointId: selfPoint._id,
    }).lean<{ workDay?: string; dailyReferenceNumber?: number }>();
    expect(selfSitting?.workDay).toBe(sitting?.workDay);
    expect(selfSitting?.dailyReferenceNumber).toBe(sitting?.dailyReferenceNumber);
    expect(await DailySalesReport.countDocuments({ businessId })).toBe(1);
  });

  it("leaves no report behind when an empty opened instance is discarded", async () => {
    const business = await makeBusiness({
      currencyTrade: "USD",
      address: addr,
    });
    const businessId = business._id as Types.ObjectId;
    const waiter = await makeActor(businessId, "Manager");
    const point = await SalesPoint.create({
      businessId,
      salesPointName: "Discard",
      salesPointType: "table",
      selfOrdering: false,
      qrCode: "x".repeat(64),
    });
    const opened = await openStaffTab(
      app,
      waiter.auth,
      businessId,
      point._id,
    );
    expect(opened.statusCode, opened.body).toBe(201);
    const instance = await SalesInstance.findOne({ salesPointId: point._id });
    await SalesInstance.deleteOne({ _id: instance!._id });
    expect(await DailySalesReport.countDocuments({ businessId })).toBe(0);
  });

  it("reads by stored work day with business-local legacy fallback", async () => {
    const business = await makeBusiness({
      timezone: "Asia/Tokyo",
      currencyTrade: "USD",
      address: addr,
    });
    const businessId = business._id as Types.ObjectId;
    const manager = await makeActor(businessId, "Manager", false);

    const explicit = await DailySalesReport.create({
      businessId,
      dailyReferenceNumber: 9101,
      workDay: "2026-10-12",
      isDailyReportOpen: true,
      createdAt: new Date("2026-10-20T00:00:00.000Z"),
    });
    const nextDay = await DailySalesReport.create({
      businessId,
      dailyReferenceNumber: 9102,
      workDay: "2026-10-13",
      isDailyReportOpen: true,
      createdAt: new Date("2026-10-12T00:00:00.000Z"),
    });
    const legacy = await DailySalesReport.create({
      businessId,
      dailyReferenceNumber: 9103,
      isDailyReportOpen: true,
      createdAt: new Date("2026-10-11T20:00:00.000Z"), // 2026-10-12 05:00 Tokyo
    });

    const byWorkDay = await app.inject({
      method: "GET",
      url: `/api/v1/dailySalesReports/business/${businessId}?workDay=2026-10-12`,
      headers: { authorization: manager.auth },
    });
    expect(byWorkDay.statusCode, byWorkDay.body).toBe(200);
    const dayBody = byWorkDay.json() as Array<{
      _id: string;
      workDay?: string;
      dailyReferenceNumber: number;
    }>;
    expect(
      dayBody.map((r) => r.dailyReferenceNumber).sort(),
    ).toEqual([9101, 9103]);
    expect(
      dayBody.find((r) => r.dailyReferenceNumber === 9103)?.workDay,
    ).toBe("2026-10-12");

    const range = await app.inject({
      method: "GET",
      url:
        `/api/v1/dailySalesReports/business/${businessId}` +
        `?startDate=2026-10-12&endDate=2026-10-13`,
      headers: { authorization: manager.auth },
    });
    expect(range.statusCode, range.body).toBe(200);
    expect(
      (range.json() as Array<{ dailyReferenceNumber: number }>)
        .map((r) => r.dailyReferenceNumber)
        .sort(),
    ).toEqual([9101, 9102, 9103]);

    const missing = await app.inject({
      method: "GET",
      url: `/api/v1/dailySalesReports/business/${businessId}?workDay=2026-10-14`,
      headers: { authorization: manager.auth },
    });
    expectProblem(missing, 404, "not-found");

    void explicit;
    void nextDay;
    void legacy;
  });

  it("allows managers and Owners without membership, and refuses lower layers and cross-tenant reads", async () => {
    const ownerWorld = await createTestOwnerCompany({ country: "USA" });
    const business = await makeBusiness({
      companyId: ownerWorld.company._id,
      currencyTrade: "USD",
      address: addr,
    });
    const businessId = business._id as Types.ObjectId;
    const ownerAuth = await generateTestToken({
      id: String(ownerWorld.user._id),
      email: ownerWorld.user.personalDetails.email,
      type: "user",
      role: "Customer",
    });
    const manager = await makeActor(businessId, "Manager", false);
    const supervisor = await makeActor(businessId, "Supervisor", false);
    const employee = await makeActor(businessId, "Waiter", false);

    const otherBusiness = await makeBusiness({
      currencyTrade: "USD",
      address: addr,
    });
    const otherManager = await makeActor(
      otherBusiness._id as Types.ObjectId,
      "Manager",
      false,
    );

    const report = await DailySalesReport.create({
      businessId,
      workDay: "2026-10-12",
      dailyReferenceNumber: 9201,
      isDailyReportOpen: true,
    });

    for (const auth of [ownerAuth, manager.auth]) {
      const list = await app.inject({
        method: "GET",
        url: `/api/v1/dailySalesReports/business/${businessId}?workDay=2026-10-12`,
        headers: { authorization: auth },
      });
      expect(list.statusCode, list.body).toBe(200);
      const byId = await app.inject({
        method: "GET",
        url: `/api/v1/dailySalesReports/${report._id}`,
        headers: { authorization: auth },
      });
      expect(byId.statusCode, byId.body).toBe(200);
    }

    for (const auth of [supervisor.auth, employee.auth]) {
      const refused = await app.inject({
        method: "GET",
        url: `/api/v1/dailySalesReports/business/${businessId}?workDay=2026-10-12`,
        headers: { authorization: auth },
      });
      expectProblem(refused, 403, "forbidden");
    }

    const crossTenant = await app.inject({
      method: "GET",
      url: `/api/v1/dailySalesReports/business/${businessId}?workDay=2026-10-12`,
      headers: { authorization: otherManager.auth },
    });
    expectProblem(crossTenant, 403, "forbidden");

    const anonymous = await app.inject({
      method: "GET",
      url: `/api/v1/dailySalesReports/business/${businessId}?workDay=2026-10-12`,
    });
    expectProblem(anonymous, 401, "unauthorized");
  });

  it("rejects client-supplied work-day and report-identity fields", async () => {
    const business = await makeBusiness({
      currencyTrade: "USD",
      address: addr,
    });
    const businessId = business._id as Types.ObjectId;
    const waiter = await makeActor(businessId, "Manager");
    const point = await SalesPoint.create({
      businessId,
      salesPointName: "T1",
      salesPointType: "table",
      selfOrdering: false,
      qrCode: "d".repeat(64),
    });

    const withWorkDay = await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers: testRequestHeaders("POST", waiter.auth),
      payload: {
        salesPointId: point._id.toString(),
        guests: 2,
        businessId: businessId.toString(),
        workDay: "2026-10-12",
      },
    });
    expect(withWorkDay.statusCode).toBe(400);

    const withReference = await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers: testRequestHeaders("POST", waiter.auth),
      payload: {
        salesPointId: point._id.toString(),
        guests: 2,
        businessId: businessId.toString(),
        dailyReferenceNumber: 123,
      },
    });
    expect(withReference.statusCode).toBe(400);

    for (const serverOwned of [
      { dailyReferenceNumber: 123 },
      { workDay: "2026-10-12" },
    ]) {
      const draftWithServerField = await app.inject({
        method: "POST",
        url: "/api/v1/orders",
        headers: testRequestHeaders("POST", waiter.auth),
        payload: {
          salesInstanceId: new Types.ObjectId().toString(),
          businessId: businessId.toString(),
          businessGoodId: new Types.ObjectId().toString(),
          orderGrossPrice: 10,
          orderNetPrice: 10,
          orderCostPrice: 3,
          ...serverOwned,
        },
      });
      expect(draftWithServerField.statusCode).toBe(400);
    }
  });

  it("reuses one report under concurrent first self-service pay-to-commit", async () => {
    const business = await makeBusiness({
      timezone: "UTC",
      currencyTrade: "USD",
      address: addr,
      acceptsDelivery: true,
      businessOpeningHours: alwaysOpenHours,
      deliveryOpeningWindows: deliveryWindowsAllDays,
    });
    const businessId = business._id as Types.ObjectId;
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
    const customer = await makeCustomer();
    const deliveryPayload = {
      businessId: businessId.toString(),
      ordersArr: [
        {
          businessGoodId: good._id.toString(),
          orderGrossPrice: 10,
          orderNetPrice: 10,
          orderCostPrice: 3,
        },
      ],
      paymentMethodArr: [
        {
          paymentMethodType: "Cash",
          methodBranch: "Cash",
          methodSalesTotal: 10,
        },
      ],
    };

    const responses = await Promise.all(
      [0, 1].map(() =>
        app.inject({
          method: "POST",
          url: "/api/v1/salesInstances/delivery",
          headers: testRequestHeaders("POST", customer.auth),
          payload: deliveryPayload,
        }),
      ),
    );
    for (const response of responses) {
      expect(response.statusCode, response.body).toBe(201);
    }
    expect(await SalesInstance.countDocuments({ businessId })).toBe(2);
    expect(await DailySalesReport.countDocuments({ businessId })).toBe(1);
  });

  it("opens exactly one report under concurrent first sends", async () => {
    const business = await makeBusiness({
      timezone: "UTC",
      currencyTrade: "USD",
      address: addr,
    });
    const businessId = business._id as Types.ObjectId;
    const waiter = await makeActor(businessId, "Manager");
    const good = await BusinessGood.create({
      businessId,
      name: "Concurrent Burger",
      keyword: "concurrent-burger",
      mainCategory: "Food",
      onMenu: true,
      available: true,
      sellingPrice: 10,
      costPrice: 3,
    });
    const points = await Promise.all(
      [0, 1].map((index) =>
        SalesPoint.create({
          businessId,
          salesPointName: `C${index}`,
          salesPointType: "table",
          selfOrdering: false,
          qrCode: `${index}`.repeat(64),
        }),
      ),
    );
    const instances = [];
    for (const point of points) {
      expect(
        (await openStaffTab(app, waiter.auth, businessId, point._id))
          .statusCode,
      ).toBe(201);
      const instance = await SalesInstance.findOne({
        salesPointId: point._id,
      }).lean<{ _id: Types.ObjectId; dailyReferenceNumber?: number }>();
      instances.push(instance!);
    }
    const drafts = [];
    for (const instance of instances) {
      const draft = await createDraft(app, waiter.auth, {
        businessId,
        salesInstanceId: instance._id,
        businessGoodId: good._id,
        });
      expect(draft.statusCode, draft.body).toBe(201);
      drafts.push(new Types.ObjectId(draft.json()._id));
    }

    const responses = await Promise.all(
      drafts.map((orderId) => sendBatch(app, waiter.auth, orderId)),
    );
    for (const response of responses) {
      expect(response.statusCode, response.body).toBe(201);
    }
    expect(await DailySalesReport.countDocuments({ businessId })).toBe(1);
  });
});
