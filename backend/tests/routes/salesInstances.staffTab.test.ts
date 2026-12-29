/**
 * Staff-tab open seam — on-duty open with responsibility, one-open conflict,
 * QR-scan open, guest and client patch, derived POS availability, and
 * Delivery/Kiosk plus auth refusals. Failures are RFC 9457 problem details.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { Types } from "mongoose";

import { generateTestToken, getTestApp } from "../setup.ts";
import Employee from "../../src/models/employee.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import SalesPoint from "../../src/models/salesPoint.ts";
import User from "../../src/models/user.ts";
import {
  createTestBusiness,
  createTestOwnerCompany,
} from "../helpers/fixtures.ts";
import { markAttemptInFlight, testRequestHeaders } from "../helpers/idempotency.ts";
import { isProblemDetails } from "../helpers/problemDetails.ts";

const validAddress = {
  country: "USA",
  state: "CA",
  city: "Los Angeles",
  street: "Main St",
  buildingNumber: "123",
  postCode: "90001",
};

type TestActor = {
  userId: Types.ObjectId;
  auth: string;
};

function isJson(response: { headers: Record<string, unknown> }): boolean {
  return String(response.headers["content-type"]).includes("application/json");
}

describe("Staff tab open", () => {
  let businessId: Types.ObjectId;
  let ownerUserId: Types.ObjectId;
  let ownerAuth: string;
  let tableId: Types.ObjectId;

  async function makeUser(): Promise<TestActor> {
    const userId = new Types.ObjectId();
    const email = `user-${userId}@test.com`;
    await User.create({
      _id: userId,
      personalDetails: { email, firstName: "Test", lastName: "User" },
    });
    const auth = await generateTestToken({
      id: userId.toString(),
      email,
      type: "user",
      role: "Customer",
    });
    return { userId, auth };
  }

  async function makeMember(
    roles: string[],
    onDuty = true,
  ): Promise<TestActor> {
    const actor = await makeUser();
    await Employee.create({
      businessId,
      userId: actor.userId,
      allEmployeeRoles: roles,
      taxNumber: `EMP-${new Types.ObjectId()}`,
      joinDate: new Date("2024-01-15"),
      vacationDaysPerYear: 20,
      active: true,
      onDuty,
    });
    return actor;
  }

  beforeEach(async () => {
    const owner = await createTestOwnerCompany();
    ownerUserId = owner.user._id;
    ownerAuth = await generateTestToken({
      id: ownerUserId.toString(),
      email: `owner-${ownerUserId}@test.com`,
      type: "user",
      role: "Customer",
    });

    const business = await createTestBusiness({
      companyId: owner.company._id,
      tradeName: "Test Restaurant",
      legalName: "Test Restaurant LLC",
      email: "test@restaurant.com",
      phoneNumber: "1234567890",
      taxNumber: `TAX-${new Types.ObjectId()}`,
      currencyTrade: "USD",
      address: validAddress,
    });
    businessId = business._id;

    const table = await SalesPoint.create({
      businessId,
      salesPointName: "Table 1",
      salesPointType: "table",
      selfOrdering: false,
      qrCode: "a".repeat(64),
    });
    tableId = table._id;
  });

  function openPayload(overrides: Record<string, unknown> = {}) {
    return {
      salesPointId: tableId.toString(),
      guests: 2,
      businessId: businessId.toString(),
      clientName: "Ada",
      ...overrides,
    };
  }

  it("stores the opener as the responsible employee on an on-duty open", async () => {
    const waiter = await makeMember(["Manager"]);
    const app = await getTestApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers: testRequestHeaders("POST", waiter.auth),
      payload: openPayload(),
    });

    expect(response.statusCode).toBe(201);
    expect(isJson(response)).toBe(true);
    const stored = await SalesInstance.findOne({ salesPointId: tableId }).lean<{
      salesInstanceStatus: string;
      openedByUserId: Types.ObjectId;
      responsibleByUserId: Types.ObjectId;
      guests: number;
      clientName?: string;
      businessId: Types.ObjectId;
    }>();
    expect(stored).toMatchObject({
      salesInstanceStatus: "Occupied",
      guests: 2,
      clientName: "Ada",
    });
    expect(String(stored?.openedByUserId)).toBe(String(waiter.userId));
    expect(String(stored?.responsibleByUserId)).toBe(String(waiter.userId));
    expect(String(stored?.businessId)).toBe(String(businessId));
  });

  it("refuses a client status and a client responsible employee on open", async () => {
    const waiter = await makeMember(["Manager"]);
    const app = await getTestApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers: testRequestHeaders("POST", waiter.auth),
      payload: openPayload({
        salesInstanceStatus: "Closed",
        responsibleByUserId: ownerUserId.toString(),
      }),
    });

    expect(response.statusCode).toBe(400);
    expect(isProblemDetails(response)).toBe(true);
  });

  it("refuses a second open staff tab on the same point", async () => {
    const first = await makeMember(["Manager"]);
    const second = await makeMember(["Manager"]);
    const app = await getTestApp();

    const opened = await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers: testRequestHeaders("POST", first.auth),
      payload: openPayload(),
    });
    expect(opened.statusCode).toBe(201);

    const blocked = await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers: testRequestHeaders("POST", second.auth),
      payload: openPayload({ clientName: "Bea" }),
    });

    expect(blocked.statusCode).toBe(409);
    expect(isProblemDetails(blocked)).toBe(true);
    expect(blocked.json()).toMatchObject({
      status: 409,
      detail: "SalesInstance already exists and it is not closed!",
    });
  });

  it("opens a staff tab from the point QR while self-ordering is off", async () => {
    const waiter = await makeMember(["Manager"]);
    const app = await getTestApp();

    const response = await app.inject({
      method: "POST",
      url: `/api/v1/salesInstances/selfOrderingLocation/${tableId}/openTable`,
      headers: testRequestHeaders("POST", waiter.auth),
      payload: {
        businessId: businessId.toString(),
        guests: 3,
        clientName: "  <b>Ada</b>  ",
      },
    });

    expect(response.statusCode).toBe(201);
    expect(isJson(response)).toBe(true);
    const body = response.json();
    expect(body.guests).toBe(3);
    expect(String(body.responsibleByUserId)).toBe(String(waiter.userId));
    expect(body.salesInstanceStatus).toBe("Occupied");
  });

  it("refuses an off-duty open and a customer open", async () => {
    const offDuty = await makeMember(["Manager"], false);
    const customer = await makeUser();
    const app = await getTestApp();

    const offDutyResponse = await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers: testRequestHeaders("POST", offDuty.auth),
      payload: openPayload(),
    });
    expect(offDutyResponse.statusCode).toBe(403);
    expect(isProblemDetails(offDutyResponse)).toBe(true);

    const customerResponse = await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers: testRequestHeaders("POST", customer.auth),
      payload: openPayload(),
    });
    expect(customerResponse.statusCode).toBe(403);
    expect(isProblemDetails(customerResponse)).toBe(true);
  });

  it("refuses another venue's point and a delivery or kiosk point", async () => {
    const waiter = await makeMember(["Manager"]);
    const other = await createTestBusiness({
      tradeName: "Other",
      legalName: "Other LLC",
      email: "other@restaurant.com",
      phoneNumber: "1234567891",
      taxNumber: `TAX-${new Types.ObjectId()}`,
      currencyTrade: "USD",
      address: validAddress,
    });
    const foreign = await SalesPoint.create({
      businessId: other._id,
      salesPointName: "Foreign",
      salesPointType: "table",
    });
    const delivery = await SalesPoint.create({
      businessId,
      salesPointName: "Delivery",
      salesPointType: "delivery",
    });
    const kiosk = await SalesPoint.create({
      businessId,
      salesPointName: "Kiosk",
      salesPointType: "kiosk",
    });
    const app = await getTestApp();

    const foreignResponse = await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers: testRequestHeaders("POST", waiter.auth),
      payload: openPayload({ salesPointId: foreign._id.toString() }),
    });
    expect(foreignResponse.statusCode).toBe(404);

    for (const pointId of [delivery._id, kiosk._id]) {
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/salesInstances",
        headers: testRequestHeaders("POST", waiter.auth),
        payload: openPayload({ salesPointId: pointId.toString() }),
      });
      expect(response.statusCode).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
    }
  });

  it("lets the responsible employee patch guests and client name", async () => {
    const waiter = await makeMember(["Manager"]);
    const app = await getTestApp();
    await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers: testRequestHeaders("POST", waiter.auth),
      payload: openPayload(),
    });
    const opened = await SalesInstance.findOne({ salesPointId: tableId }).lean<{
      _id: Types.ObjectId;
    }>();

    const response = await app.inject({
      method: "PATCH",
      url: `/api/v1/salesInstances/${opened?._id}`,
      headers: { authorization: waiter.auth },
      payload: { guests: "5", clientName: "  <b>Bea</b>  " },
    });

    expect(response.statusCode).toBe(200);
    expect(isJson(response)).toBe(true);
    expect(response.json()).toMatchObject({ guests: 5, clientName: "Bea" });

    await Employee.updateOne({ userId: waiter.userId }, { onDuty: false });
    const offDuty = await app.inject({
      method: "PATCH",
      url: `/api/v1/salesInstances/${opened?._id}`,
      headers: { authorization: waiter.auth },
      payload: { guests: 8 },
    });
    expect(offDuty.statusCode).toBe(403);
    expect(isProblemDetails(offDuty)).toBe(true);
  });

  it("lets an admin patch and refuses another employee and a client status", async () => {
    const waiter = await makeMember(["Manager"]);
    const peer = await makeMember(["Manager"]);
    const app = await getTestApp();
    await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers: testRequestHeaders("POST", waiter.auth),
      payload: openPayload(),
    });
    const opened = await SalesInstance.findOne({ salesPointId: tableId }).lean<{
      _id: Types.ObjectId;
    }>();

    const peerResponse = await app.inject({
      method: "PATCH",
      url: `/api/v1/salesInstances/${opened?._id}`,
      headers: { authorization: peer.auth },
      payload: { guests: 4 },
    });
    expect(peerResponse.statusCode).toBe(403);

    const statusResponse = await app.inject({
      method: "PATCH",
      url: `/api/v1/salesInstances/${opened?._id}`,
      headers: { authorization: ownerAuth },
      payload: { guests: 4, salesInstanceStatus: "Closed" },
    });
    expect(statusResponse.statusCode).toBe(400);

    const adminResponse = await app.inject({
      method: "PATCH",
      url: `/api/v1/salesInstances/${opened?._id}`,
      headers: { authorization: ownerAuth },
      payload: { guests: 6 },
    });
    expect(adminResponse.statusCode).toBe(200);
    expect(adminResponse.json().guests).toBe(6);
  });

  it("derives availability and omits delivery, kiosk, and deleted points", async () => {
    const waiter = await makeMember(["Manager"]);
    await SalesPoint.create({
      businessId,
      salesPointName: "Bar",
      salesPointType: "bar",
      selfOrdering: true,
    });
    await SalesPoint.create({
      businessId,
      salesPointName: "Delivery",
      salesPointType: "delivery",
    });
    await SalesPoint.create({
      businessId,
      salesPointName: "Kiosk",
      salesPointType: "kiosk",
    });
    await SalesPoint.create({
      businessId,
      salesPointName: "Gone",
      salesPointType: "table",
      deleted: true,
      deletedAt: new Date(),
    });
    const other = await createTestBusiness({
      tradeName: "Other",
      legalName: "Other LLC",
      email: "other2@restaurant.com",
      phoneNumber: "1234567892",
      taxNumber: `TAX-${new Types.ObjectId()}`,
      currencyTrade: "USD",
      address: validAddress,
    });
    await SalesPoint.create({
      businessId: other._id,
      salesPointName: "Foreign",
      salesPointType: "table",
    });

    const app = await getTestApp();
    await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers: testRequestHeaders("POST", waiter.auth),
      payload: openPayload({ clientName: undefined }),
    });

    const response = await app.inject({
      method: "GET",
      url: `/api/v1/business/${businessId}/sales-points/pos`,
      headers: { authorization: waiter.auth },
    });

    expect(response.statusCode).toBe(200);
    expect(isJson(response)).toBe(true);
    const body = response.json() as Array<{
      salesPointName: string;
      available: boolean;
      selfOrdering: boolean;
    }>;
    expect(body.map((point) => point.salesPointName).sort()).toEqual([
      "Bar",
      "Table 1",
    ]);
    expect(body.find((point) => point.salesPointName === "Table 1")).toMatchObject(
      { available: false, selfOrdering: false },
    );
    expect(body.find((point) => point.salesPointName === "Bar")).toMatchObject({
      available: true,
      selfOrdering: true,
    });
  });

  it("refuses the POS list to an off-duty caller and a customer", async () => {
    const offDuty = await makeMember(["Manager"], false);
    const customer = await makeUser();
    const app = await getTestApp();
    const url = `/api/v1/business/${businessId}/sales-points/pos`;

    const offDutyResponse = await app.inject({
      method: "GET",
      url,
      headers: { authorization: offDuty.auth },
    });
    expect(offDutyResponse.statusCode).toBe(403);

    const customerResponse = await app.inject({
      method: "GET",
      url,
      headers: { authorization: customer.auth },
    });
    expect(customerResponse.statusCode).toBe(403);

    const anonymous = await app.inject({ method: "GET", url });
    expect(anonymous.statusCode).toBe(401);
  });

  it("requires an Idempotency-Key to open a staff tab or an open-table sitting", async () => {
    const waiter = await makeMember(["Manager"]);
    const app = await getTestApp();

    const staffOpen = await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers: { authorization: waiter.auth },
      payload: openPayload(),
    });
    expect(staffOpen.statusCode).toBe(400);
    expect(isProblemDetails(staffOpen)).toBe(true);

    const openTable = await app.inject({
      method: "POST",
      url: `/api/v1/salesInstances/selfOrderingLocation/${tableId}/openTable`,
      headers: { authorization: waiter.auth },
      payload: { businessId: businessId.toString(), guests: 2 },
    });
    expect(openTable.statusCode).toBe(400);
    expect(isProblemDetails(openTable)).toBe(true);
    expect(await SalesInstance.countDocuments({ businessId })).toBe(0);
  });

  it("replays a staff-tab open retry with the same sales instance and still refuses a new open attempt", async () => {
    const waiter = await makeMember(["Manager"]);
    const app = await getTestApp();
    const key = "open-staff-tab-replay";
    const headers = testRequestHeaders("POST", waiter.auth, key);
    const payload = openPayload();

    const first = await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers,
      payload,
    });
    expect(first.statusCode, first.body).toBe(201);
    expect(first.headers["idempotency-key"]).toBe(key);

    const retry = await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers,
      payload,
    });
    expect(retry.statusCode, retry.body).toBe(201);
    expect(retry.headers["idempotency-key"]).toBe(key);
    expect(retry.json()).toEqual(first.json());
    expect(await SalesInstance.countDocuments({ businessId })).toBe(1);

    const newAttempt = await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers: testRequestHeaders("POST", waiter.auth, "open-staff-tab-new"),
      payload,
    });
    expect(newAttempt.statusCode).toBe(409);
    expect(isProblemDetails(newAttempt)).toBe(true);
    expect(newAttempt.json()).toMatchObject({
      detail: "SalesInstance already exists and it is not closed!",
    });
    expect(await SalesInstance.countDocuments({ businessId })).toBe(1);
  });

  it("replays a committed staff-tab open after the first reply is lost", async () => {
    const waiter = await makeMember(["Manager"]);
    const app = await getTestApp();
    const key = "open-staff-tab-lost-reply";
    const headers = testRequestHeaders("POST", waiter.auth, key);
    const payload = openPayload();

    const lost = await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers: { ...headers, "x-test-fail-response": "1" },
      payload,
    });
    expect(lost.statusCode).toBe(500);
    expect(await SalesInstance.countDocuments({ businessId })).toBe(1);

    const retry = await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers,
      payload,
    });
    expect(retry.statusCode, retry.body).toBe(201);
    expect(retry.headers["idempotency-key"]).toBe(key);
    expect(retry.json()).toEqual({
      message: "SalesInstance created successfully!",
    });
    expect(await SalesInstance.countDocuments({ businessId })).toBe(1);
  });

  it("replays a committed QR open-table after the first reply is lost", async () => {
    const waiter = await makeMember(["Manager"]);
    const app = await getTestApp();
    const key = "open-table-lost-reply";
    const headers = testRequestHeaders("POST", waiter.auth, key);
    const payload = {
      businessId: businessId.toString(),
      guests: 3,
      clientName: "Ada",
    };

    const lost = await app.inject({
      method: "POST",
      url: `/api/v1/salesInstances/selfOrderingLocation/${tableId}/openTable`,
      headers: { ...headers, "x-test-fail-response": "1" },
      payload,
    });
    expect(lost.statusCode).toBe(500);
    const stored = await SalesInstance.findOne({ salesPointId: tableId })
      .select("_id")
      .lean<{ _id: Types.ObjectId }>();
    expect(stored).not.toBeNull();

    const retry = await app.inject({
      method: "POST",
      url: `/api/v1/salesInstances/selfOrderingLocation/${tableId}/openTable`,
      headers,
      payload,
    });
    expect(retry.statusCode, retry.body).toBe(201);
    expect(retry.headers["idempotency-key"]).toBe(key);
    expect(retry.json()._id).toBe(String(stored?._id));
    expect(await SalesInstance.countDocuments({ businessId })).toBe(1);
  });

  it("replays a QR open-table retry with the same sales instance", async () => {
    const waiter = await makeMember(["Manager"]);
    const app = await getTestApp();
    const key = "open-table-replay";
    const headers = testRequestHeaders("POST", waiter.auth, key);
    const payload = {
      businessId: businessId.toString(),
      guests: 3,
      clientName: "Ada",
    };

    const first = await app.inject({
      method: "POST",
      url: `/api/v1/salesInstances/selfOrderingLocation/${tableId}/openTable`,
      headers,
      payload,
    });
    expect(first.statusCode, first.body).toBe(201);
    expect(first.headers["idempotency-key"]).toBe(key);
    const firstId = first.json()._id;

    const retry = await app.inject({
      method: "POST",
      url: `/api/v1/salesInstances/selfOrderingLocation/${tableId}/openTable`,
      headers,
      payload,
    });
    expect(retry.statusCode, retry.body).toBe(201);
    expect(retry.headers["idempotency-key"]).toBe(key);
    expect(retry.json()).toEqual(first.json());
    expect(retry.json()._id).toBe(firstId);
    expect(await SalesInstance.countDocuments({ businessId })).toBe(1);

    const different = await app.inject({
      method: "POST",
      url: `/api/v1/salesInstances/selfOrderingLocation/${tableId}/openTable`,
      headers,
      payload: { ...payload, guests: 5 },
    });
    expect(different.statusCode).toBe(409);
    expect(isProblemDetails(different)).toBe(true);
    expect(await SalesInstance.countDocuments({ businessId })).toBe(1);

    await markAttemptInFlight(key);
    const inFlight = await app.inject({
      method: "POST",
      url: `/api/v1/salesInstances/selfOrderingLocation/${tableId}/openTable`,
      headers,
      payload,
    });
    expect(inFlight.statusCode).toBe(409);
    expect(inFlight.json().type).toBe(
      "https://restaurant-pos.app/errors/idempotency-in-progress",
    );
    expect(await SalesInstance.countDocuments({ businessId })).toBe(1);
  });

  it("rejects a same-key open with a different payload or while the first attempt is in flight", async () => {
    const waiter = await makeMember(["Manager"]);
    const app = await getTestApp();
    const key = "open-staff-tab-fingerprint";
    const headers = testRequestHeaders("POST", waiter.auth, key);

    const first = await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers,
      payload: openPayload(),
    });
    expect(first.statusCode, first.body).toBe(201);

    const different = await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers,
      payload: openPayload({ guests: 4 }),
    });
    expect(different.statusCode).toBe(409);
    expect(isProblemDetails(different)).toBe(true);
    expect(await SalesInstance.countDocuments({ businessId })).toBe(1);

    await markAttemptInFlight(key);
    const inFlight = await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers,
      payload: openPayload(),
    });
    expect(inFlight.statusCode).toBe(409);
    expect(isProblemDetails(inFlight)).toBe(true);
    expect(inFlight.json().type).toBe(
      "https://restaurant-pos.app/errors/idempotency-in-progress",
    );
    expect(await SalesInstance.countDocuments({ businessId })).toBe(1);
  });

  it("keeps guest-count and client-name edits natural repeats without a key", async () => {
    const waiter = await makeMember(["Manager"]);
    const app = await getTestApp();
    await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers: testRequestHeaders("POST", waiter.auth),
      payload: openPayload(),
    });
    const opened = await SalesInstance.findOne({ salesPointId: tableId }).lean<{
      _id: Types.ObjectId;
    }>();

    const body = { guests: 4, clientName: "  <b>Bea</b>  " };
    const first = await app.inject({
      method: "PATCH",
      url: `/api/v1/salesInstances/${opened?._id}`,
      headers: { authorization: waiter.auth },
      payload: body,
    });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject({ guests: 4, clientName: "Bea" });

    const repeat = await app.inject({
      method: "PATCH",
      url: `/api/v1/salesInstances/${opened?._id}`,
      headers: { authorization: waiter.auth },
      payload: body,
    });
    expect(repeat.statusCode, repeat.body).toBe(200);
    expect(repeat.json()).toEqual(first.json());
    expect(
      await SalesInstance.findById(opened?._id)
        .select("guests clientName")
        .lean(),
    ).toMatchObject({ guests: 4, clientName: "Bea" });
  });

});
