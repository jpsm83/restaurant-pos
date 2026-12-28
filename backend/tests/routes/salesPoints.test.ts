/**
 * Served sales-points HTTP seam — venue-scoped list and create, access,
 * uniqueness, served-type allow-list, server-owned QR, and isolation.
 * Failures are RFC 9457 problem details. Writes never audit or push live
 * events.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { Types } from "mongoose";
import type { SalesPointView } from "restaurant-pos-packages/interfaces/ISalesPoint";

import { generateTestToken, getTestApp } from "../setup.ts";
import {
  expectIdempotentReplay,
  testRequestHeaders,
} from "../helpers/idempotency.ts";
import AuditEntry from "../../src/models/auditEntry.ts";
import Employee from "../../src/models/employee.ts";
import Notification from "../../src/models/notification.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import SalesPoint from "../../src/models/salesPoint.ts";
import User from "../../src/models/user.ts";
import {
  createTestBusiness,
  createTestOwnerCompany,
} from "../helpers/fixtures.ts";
import {
  detail,
  errorMessages,
  errorPaths,
  isProblemDetails,
} from "../helpers/problemDetails.ts";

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
  email: string;
  auth: string;
};

function isJson(response: { headers: Record<string, unknown> }): boolean {
  return String(response.headers["content-type"]).includes("application/json");
}

const createBody = {
  salesPointName: "Table 1",
  salesPointType: "table",
};

describe("Sales points routes", () => {
  let businessId: Types.ObjectId;
  let ownerUserId: Types.ObjectId;
  let ownerAuth: string;
  let pointsUrl: string;

  async function makeUser(
    firstName = "Test",
    lastName = "User",
  ): Promise<TestActor> {
    const userId = new Types.ObjectId();
    const email = `user-${userId}@test.com`;
    await User.create({
      _id: userId,
      personalDetails: { email, firstName, lastName },
    });
    const auth = await generateTestToken({
      id: userId.toString(),
      email,
      type: "user",
      role: "Customer",
    });
    return { userId, email, auth };
  }

  async function makeMember(roles: string[]): Promise<TestActor> {
    const actor = await makeUser();
    await Employee.create({
      businessId,
      userId: actor.userId,
      allEmployeeRoles: roles,
      taxNumber: `EMP-${new Types.ObjectId()}`,
      joinDate: new Date("2024-01-15"),
      vacationDaysPerYear: 20,
      active: true,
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
    pointsUrl = `/api/v1/business/${businessId}/sales-points`;
  });

  describe("GET /api/v1/business/:businessId/sales-points", () => {
    it("refuses an unauthenticated read", async () => {
      const app = await getTestApp();
      const response = await app.inject({ method: "GET", url: pointsUrl });

      expect(response.statusCode).toBe(401);
      expect(isProblemDetails(response)).toBe(true);
      expect(response.json()).toMatchObject({
        status: 401,
        detail: "Authentication required",
      });
    });

    it("refuses a caller with no access to the venue", async () => {
      const outsider = await makeUser();
      const app = await getTestApp();
      const response = await app.inject({
        method: "GET",
        url: pointsUrl,
        headers: { authorization: outsider.auth },
      });

      expect(response.statusCode).toBe(403);
      expect(isProblemDetails(response)).toBe(true);
      expect(response.json()).toMatchObject({
        status: 403,
        detail: "Forbidden",
      });
    });

    it("returns an empty list when the venue has no points", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "GET",
        url: pointsUrl,
        headers: { authorization: manager.auth },
      });

      expect(response.statusCode).toBe(200);
      expect(isJson(response)).toBe(true);
      expect(response.json()).toEqual([]);
    });

    it("lists this venue's points and hides another venue's points", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: createBody,
      });
      await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: {
          salesPointName: "Bar 1",
          salesPointType: "bar",
        },
      });

      const other = await createTestOwnerCompany();
      const otherBusiness = await createTestBusiness({
        companyId: other.company._id,
        tradeName: "Other Venue",
        currencyTrade: "USD",
        taxNumber: `TAX-${new Types.ObjectId()}`,
        address: validAddress,
      });
      const otherAuth = await generateTestToken({
        id: other.user._id.toString(),
        email: `owner-${other.user._id}@test.com`,
        type: "user",
        role: "Customer",
      });
      await app.inject({
        method: "POST",
        url: `/api/v1/business/${otherBusiness._id}/sales-points`,
        headers: testRequestHeaders("POST", otherAuth),
        payload: {
          salesPointName: "Secret",
          salesPointType: "table",
        },
      });

      const response = await app.inject({
        method: "GET",
        url: pointsUrl,
        headers: { authorization: manager.auth },
      });

      expect(response.statusCode).toBe(200);
      expect(isJson(response)).toBe(true);
      const body = response.json() as SalesPointView[];
      expect(body.map((row) => row.salesPointName)).toEqual([
        "Bar 1",
        "Table 1",
      ]);
      expect(body.map((row) => row.salesPointName)).not.toContain("Secret");
    });

    it.each(["employee", "supervisor"] as const)(
      "refuses a %s authoring list",
      async (layer) => {
        const role = layer === "employee" ? "Waiter" : "Supervisor";
        const member = await makeMember([role]);
        const app = await getTestApp();
        const response = await app.inject({
          method: "GET",
          url: pointsUrl,
          headers: { authorization: member.auth },
        });

        expect(response.statusCode).toBe(403);
        expect(isProblemDetails(response)).toBe(true);
        expect(response.json()).toMatchObject({
          status: 403,
          detail: "Forbidden",
        });
      },
    );
  });

  describe("POST /api/v1/business/:businessId/sales-points", () => {
    it("lets a manager create a served point with a server-issued QR", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: createBody,
      });

      expect(response.statusCode).toBe(201);
      expect(isJson(response)).toBe(true);
      const body = response.json() as SalesPointView;
      expect(body).toMatchObject({
        salesPointName: "Table 1",
        salesPointType: "table",
        selfOrdering: false,
        businessId: String(businessId),
      });
      expect(body.id).toBeTruthy();
      expect(body.qrCode).toMatch(/^[a-f0-9]{64}$/);
    });

    it("defaults selfOrdering to false and allows spot with it off", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: {
          salesPointName: "Spot A",
          salesPointType: "spot",
        },
      });

      expect(response.statusCode).toBe(201);
      expect(isJson(response)).toBe(true);
      const body = response.json() as SalesPointView;
      expect(body.selfOrdering).toBe(false);
      expect(body.qrCode).toMatch(/^[a-f0-9]{64}$/);
    });

    it("persists selfOrdering true when requested", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: {
          ...createBody,
          selfOrdering: true,
        },
      });

      expect(response.statusCode).toBe(201);
      expect((response.json() as SalesPointView).selfOrdering).toBe(true);
    });

    it("lets an Owner create a point without Employee membership", async () => {
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", ownerAuth),
        payload: createBody,
      });

      expect(response.statusCode).toBe(201);
      expect(isJson(response)).toBe(true);
    });

    it("lets an admin create a point", async () => {
      const admin = await makeMember(["Admin"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", admin.auth),
        payload: createBody,
      });

      expect(response.statusCode).toBe(201);
      expect(isJson(response)).toBe(true);
    });

    it("refuses a name that sanitizes to an active point's name", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const created = await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: {
          salesPointName: "  <b>Table</b>   1  ",
          salesPointType: "table",
        },
      });

      expect(created.statusCode).toBe(201);
      expect(isJson(created)).toBe(true);
      expect((created.json() as SalesPointView).salesPointName).toBe("Table 1");

      const collision = await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: createBody,
      });
      expect(collision.statusCode).toBe(409);
      expect(isProblemDetails(collision)).toBe(true);
      expect(collision.json()).toMatchObject({
        status: 409,
        detail:
          "A sales point with this name already exists for this venue.",
      });
      expect(await SalesPoint.countDocuments()).toBe(1);
    });

    it("allows a name that belongs only to a soft-deleted point", async () => {
      await SalesPoint.syncIndexes();
      const manager = await makeMember(["Manager"]);
      await SalesPoint.create({
        businessId,
        salesPointName: "Patio",
        salesPointType: "room",
        selfOrdering: false,
        qrCode: "retired-identity",
        deleted: true,
        deletedAt: new Date(),
      });
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: {
          salesPointName: "Patio",
          salesPointType: "room",
        },
      });

      expect(response.statusCode).toBe(201);
      expect(isJson(response)).toBe(true);
      const body = response.json() as SalesPointView;
      expect(body.salesPointName).toBe("Patio");
      expect(body.selfOrdering).toBe(false);
      expect(body.qrCode).toMatch(/^[a-f0-9]{64}$/);
      expect(body.qrCode).not.toBe("retired-identity");

      const list = await app.inject({
        method: "GET",
        url: pointsUrl,
        headers: { authorization: manager.auth },
      });
      expect(list.statusCode).toBe(200);
      const names = (list.json() as SalesPointView[]).map(
        (row) => row.salesPointName,
      );
      expect(names).toEqual(["Patio"]);
    });

    it("refuses a duplicate name among active points (case-sensitive)", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: createBody,
      });
      const duplicate = await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: createBody,
      });
      expect(duplicate.statusCode).toBe(409);
      expect(isProblemDetails(duplicate)).toBe(true);
      expect(detail(duplicate)).toBe(
        "A sales point with this name already exists for this venue.",
      );

      const differentCase = await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: {
          salesPointName: "table 1",
          salesPointType: "table",
        },
      });
      expect(differentCase.statusCode).toBe(201);
      expect(isJson(differentCase)).toBe(true);
      expect(differentCase.json()).toMatchObject({
        salesPointName: "table 1",
        salesPointType: "table",
        selfOrdering: false,
      });
    });

    it("allows the same name at another venue", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: createBody,
      });

      const other = await createTestOwnerCompany();
      const otherBusiness = await createTestBusiness({
        companyId: other.company._id,
        tradeName: "Other Venue",
        currencyTrade: "USD",
        taxNumber: `TAX-${new Types.ObjectId()}`,
        address: validAddress,
      });
      const otherAuth = await generateTestToken({
        id: other.user._id.toString(),
        email: `owner-${other.user._id}@test.com`,
        type: "user",
        role: "Customer",
      });
      const response = await app.inject({
        method: "POST",
        url: `/api/v1/business/${otherBusiness._id}/sales-points`,
        headers: testRequestHeaders("POST", otherAuth),
        payload: createBody,
      });

      expect(response.statusCode).toBe(201);
      expect(isJson(response)).toBe(true);
    });

    it("rejects delivery and kiosk types", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      for (const salesPointType of ["delivery", "kiosk"]) {
        const response = await app.inject({
          method: "POST",
          url: pointsUrl,
          headers: testRequestHeaders("POST", manager.auth),
          payload: {
            salesPointName: `Bad ${salesPointType}`,
            salesPointType,
          },
        });
        expect(response.statusCode).toBe(400);
        expect(isProblemDetails(response)).toBe(true);
        expect(response.json()).toMatchObject({
          status: 400,
          detail: "Request body is invalid",
        });
        expect(errorPaths(response)).toContain("salesPointType");
      }
    });

    it("rejects a client-supplied qrCode and unknown fields", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const withQr = await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: {
          ...createBody,
          qrCode: "client-owned",
        },
      });
      expect(withQr.statusCode).toBe(400);
      expect(isProblemDetails(withQr)).toBe(true);
      expect(withQr.json()).toMatchObject({
        status: 400,
        detail: "Request body is invalid",
      });
      expect(errorMessages(withQr).join(" ")).toContain("qrCode");

      const unknown = await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { ...createBody, extra: true },
      });
      expect(unknown.statusCode).toBe(400);
      expect(isProblemDetails(unknown)).toBe(true);
      expect(errorPaths(unknown).length).toBeGreaterThan(0);
    });

    it("saves nothing when a required field is omitted", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const missingType = await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { salesPointName: "Table 9" },
      });
      expect(missingType.statusCode).toBe(400);
      expect(isProblemDetails(missingType)).toBe(true);
      expect(await SalesPoint.countDocuments()).toBe(0);

      const missingName = await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { salesPointType: "table" },
      });
      expect(missingName.statusCode).toBe(400);
      expect(await SalesPoint.countDocuments()).toBe(0);
    });

    it("writes no audit entry and no in-app notification", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: createBody,
      });

      expect(response.statusCode).toBe(201);
      expect(await AuditEntry.countDocuments()).toBe(0);
      expect(await Notification.countDocuments()).toBe(0);
    });

    it.each(["employee", "supervisor"] as const)(
      "refuses a %s write",
      async (layer) => {
        const role = layer === "employee" ? "Waiter" : "Supervisor";
        const member = await makeMember([role]);
        const app = await getTestApp();
        const response = await app.inject({
          method: "POST",
          url: pointsUrl,
          headers: testRequestHeaders("POST", member.auth),
          payload: createBody,
        });

        expect(response.statusCode).toBe(403);
        expect(isProblemDetails(response)).toBe(true);
        expect(response.json()).toMatchObject({
          status: 403,
          detail: "Forbidden",
        });
      },
    );

    it("refuses a customer with no venue access", async () => {
      const customer = await makeUser("Guest", "Customer");
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", customer.auth),
        payload: createBody,
      });

      expect(response.statusCode).toBe(403);
      expect(isProblemDetails(response)).toBe(true);
      expect(response.json()).toMatchObject({
        status: 403,
        detail: "Forbidden",
      });
    });

    it("refuses creating on another venue", async () => {
      const manager = await makeMember(["Manager"]);
      const other = await createTestOwnerCompany();
      const otherBusiness = await createTestBusiness({
        companyId: other.company._id,
        tradeName: "Other Venue",
        currencyTrade: "USD",
        taxNumber: `TAX-${new Types.ObjectId()}`,
        address: validAddress,
      });
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: `/api/v1/business/${otherBusiness._id}/sales-points`,
        headers: testRequestHeaders("POST", manager.auth),
        payload: createBody,
      });

      expect(response.statusCode).toBe(403);
      expect(isProblemDetails(response)).toBe(true);
    });
  });

  async function createPoint(
    auth: string,
    payload: Record<string, unknown> = createBody,
  ): Promise<SalesPointView> {
    const app = await getTestApp();
    const response = await app.inject({
      method: "POST",
      url: pointsUrl,
      headers: testRequestHeaders("POST", auth),
      payload,
    });
    expect(response.statusCode).toBe(201);
    return response.json() as SalesPointView;
  }

  describe("PATCH /api/v1/business/:businessId/sales-points/:salesPointId", () => {
    it("lets a manager edit name, type, and self-ordering, keeping the QR", async () => {
      const manager = await makeMember(["Manager"]);
      const point = await createPoint(manager.auth);
      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${pointsUrl}/${point.id}`,
        headers: { authorization: manager.auth },
        payload: {
          salesPointName: "Table 2",
          salesPointType: "bar",
          selfOrdering: true,
        },
      });

      expect(response.statusCode).toBe(200);
      expect(isJson(response)).toBe(true);
      const body = response.json() as SalesPointView;
      expect(body).toMatchObject({
        id: point.id,
        salesPointName: "Table 2",
        salesPointType: "bar",
        selfOrdering: true,
        businessId: String(businessId),
      });
      expect(body.qrCode).toBe(point.qrCode);
    });

    it("lets an Owner edit a point without Employee membership", async () => {
      const point = await createPoint(ownerAuth);
      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${pointsUrl}/${point.id}`,
        headers: { authorization: ownerAuth },
        payload: { salesPointName: "Owner Table" },
      });

      expect(response.statusCode).toBe(200);
      expect((response.json() as SalesPointView).salesPointName).toBe(
        "Owner Table",
      );
    });

    it("allows renaming a point to its own current name", async () => {
      const manager = await makeMember(["Manager"]);
      const point = await createPoint(manager.auth);
      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${pointsUrl}/${point.id}`,
        headers: { authorization: manager.auth },
        payload: { salesPointName: point.salesPointName },
      });

      expect(response.statusCode).toBe(200);
      expect((response.json() as SalesPointView).salesPointName).toBe(
        point.salesPointName,
      );
    });

    it("rejects a rename that collides with another active point", async () => {
      const manager = await makeMember(["Manager"]);
      await createPoint(manager.auth);
      const bar = await createPoint(manager.auth, {
        salesPointName: "Bar 1",
        salesPointType: "bar",
      });
      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${pointsUrl}/${bar.id}`,
        headers: { authorization: manager.auth },
        payload: { salesPointName: "Table 1" },
      });

      expect(response.statusCode).toBe(409);
      expect(isProblemDetails(response)).toBe(true);
      expect(detail(response)).toBe(
        "A sales point with this name already exists for this venue.",
      );
    });

    it("rejects delivery and kiosk types on edit", async () => {
      const manager = await makeMember(["Manager"]);
      const point = await createPoint(manager.auth);
      const app = await getTestApp();
      for (const salesPointType of ["delivery", "kiosk"]) {
        const response = await app.inject({
          method: "PATCH",
          url: `${pointsUrl}/${point.id}`,
          headers: { authorization: manager.auth },
          payload: { salesPointType },
        });
        expect(response.statusCode).toBe(400);
        expect(isProblemDetails(response)).toBe(true);
        expect(errorPaths(response)).toContain("salesPointType");
      }
    });

    it("rejects a client-supplied qrCode and unknown fields on edit", async () => {
      const manager = await makeMember(["Manager"]);
      const point = await createPoint(manager.auth);
      const app = await getTestApp();
      const withQr = await app.inject({
        method: "PATCH",
        url: `${pointsUrl}/${point.id}`,
        headers: { authorization: manager.auth },
        payload: { qrCode: "client-owned" },
      });
      expect(withQr.statusCode).toBe(400);
      expect(isProblemDetails(withQr)).toBe(true);
      expect(errorMessages(withQr).join(" ")).toContain("qrCode");

      const unknown = await app.inject({
        method: "PATCH",
        url: `${pointsUrl}/${point.id}`,
        headers: { authorization: manager.auth },
        payload: { extra: true },
      });
      expect(unknown.statusCode).toBe(400);
      expect(isProblemDetails(unknown)).toBe(true);
    });

    it("returns 404 for an unknown point of this venue", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${pointsUrl}/${new Types.ObjectId()}`,
        headers: { authorization: manager.auth },
        payload: { salesPointName: "Ghost" },
      });

      expect(response.statusCode).toBe(404);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("cannot edit another venue's point (invisible under this venue)", async () => {
      const manager = await makeMember(["Manager"]);
      const other = await createTestOwnerCompany();
      const otherBusiness = await createTestBusiness({
        companyId: other.company._id,
        tradeName: "Other Venue",
        currencyTrade: "USD",
        taxNumber: `TAX-${new Types.ObjectId()}`,
        address: validAddress,
      });
      const otherAuth = await generateTestToken({
        id: other.user._id.toString(),
        email: `owner-${other.user._id}@test.com`,
        type: "user",
        role: "Customer",
      });
      const app = await getTestApp();
      const foreign = await app.inject({
        method: "POST",
        url: `/api/v1/business/${otherBusiness._id}/sales-points`,
        headers: testRequestHeaders("POST", otherAuth),
        payload: createBody,
      });
      const foreignId = (foreign.json() as SalesPointView).id;

      // Same point id, but addressed under the manager's own venue → 404.
      const response = await app.inject({
        method: "PATCH",
        url: `${pointsUrl}/${foreignId}`,
        headers: { authorization: manager.auth },
        payload: { salesPointName: "Hijack" },
      });
      expect(response.statusCode).toBe(404);

      // Addressed under the foreign venue → access refused.
      const crossVenue = await app.inject({
        method: "PATCH",
        url: `/api/v1/business/${otherBusiness._id}/sales-points/${foreignId}`,
        headers: { authorization: manager.auth },
        payload: { salesPointName: "Hijack" },
      });
      expect(crossVenue.statusCode).toBe(403);
    });

    it("writes no audit entry and no in-app notification on edit", async () => {
      const manager = await makeMember(["Manager"]);
      const point = await createPoint(manager.auth);
      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${pointsUrl}/${point.id}`,
        headers: { authorization: manager.auth },
        payload: { selfOrdering: true },
      });

      expect(response.statusCode).toBe(200);
      expect(await AuditEntry.countDocuments()).toBe(0);
      expect(await Notification.countDocuments()).toBe(0);
    });

    it.each(["employee", "supervisor"] as const)(
      "refuses a %s edit",
      async (layer) => {
        const manager = await makeMember(["Manager"]);
        const point = await createPoint(manager.auth);
        const role = layer === "employee" ? "Waiter" : "Supervisor";
        const member = await makeMember([role]);
        const app = await getTestApp();
        const response = await app.inject({
          method: "PATCH",
          url: `${pointsUrl}/${point.id}`,
          headers: { authorization: member.auth },
          payload: { salesPointName: "Nope" },
        });

        expect(response.statusCode).toBe(403);
        expect(isProblemDetails(response)).toBe(true);
      },
    );

    it("refuses a customer with no venue access", async () => {
      const manager = await makeMember(["Manager"]);
      const point = await createPoint(manager.auth);
      const customer = await makeUser("Guest", "Customer");
      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${pointsUrl}/${point.id}`,
        headers: { authorization: customer.auth },
        payload: { salesPointName: "Nope" },
      });

      expect(response.statusCode).toBe(403);
      expect(isProblemDetails(response)).toBe(true);
    });
  });

  describe("POST /api/v1/business/:businessId/sales-points/:salesPointId/reissue-qr", () => {
    it("reissues a fresh QR and retires the previous identity", async () => {
      const manager = await makeMember(["Manager"]);
      const point = await createPoint(manager.auth);
      const oldQr = point.qrCode;
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: `${pointsUrl}/${point.id}/reissue-qr`,
        headers: testRequestHeaders("POST", manager.auth),
      });

      expect(response.statusCode).toBe(200);
      expect(isJson(response)).toBe(true);
      const body = response.json() as SalesPointView;
      expect(body.id).toBe(point.id);
      expect(body.qrCode).toMatch(/^[a-f0-9]{64}$/);
      expect(body.qrCode).not.toBe(oldQr);

      // The old code no longer resolves to the point; the new one does.
      expect(await SalesPoint.findOne({ qrCode: oldQr }).lean()).toBeNull();
      const byNew = await SalesPoint.findOne({ qrCode: body.qrCode })
        .select("_id")
        .lean();
      expect(String(byNew?._id)).toBe(point.id);

      // A later read shows the new QR.
      const list = await app.inject({
        method: "GET",
        url: pointsUrl,
        headers: { authorization: manager.auth },
      });
      expect((list.json() as SalesPointView[])[0]?.qrCode).toBe(body.qrCode);
    });

    it("returns 404 for an unknown point of this venue", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: `${pointsUrl}/${new Types.ObjectId()}/reissue-qr`,
        headers: testRequestHeaders("POST", manager.auth),
      });

      expect(response.statusCode).toBe(404);
      expect(isProblemDetails(response)).toBe(true);
    });

    it.each(["employee", "supervisor"] as const)(
      "refuses a %s reissue",
      async (layer) => {
        const manager = await makeMember(["Manager"]);
        const point = await createPoint(manager.auth);
        const role = layer === "employee" ? "Waiter" : "Supervisor";
        const member = await makeMember([role]);
        const app = await getTestApp();
        const response = await app.inject({
          method: "POST",
          url: `${pointsUrl}/${point.id}/reissue-qr`,
          headers: testRequestHeaders("POST", member.auth),
        });

        expect(response.statusCode).toBe(403);
        expect(isProblemDetails(response)).toBe(true);
      },
    );

    it("cannot reissue a QR on another venue's point", async () => {
      const manager = await makeMember(["Manager"]);
      const point = await createPoint(manager.auth);
      const other = await createTestOwnerCompany();
      const otherBusiness = await createTestBusiness({
        companyId: other.company._id,
        tradeName: "Other Venue",
        currencyTrade: "USD",
        taxNumber: `TAX-${new Types.ObjectId()}`,
        address: validAddress,
      });
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: `/api/v1/business/${otherBusiness._id}/sales-points/${point.id}/reissue-qr`,
        headers: testRequestHeaders("POST", manager.auth),
      });

      expect(response.statusCode).toBe(403);
      expect(isProblemDetails(response)).toBe(true);
    });
  });

  async function openTab(
    salesPointId: string,
    status = "Occupied",
  ): Promise<void> {
    await SalesInstance.create({
      businessId,
      salesPointId: new Types.ObjectId(salesPointId),
      dailyReferenceNumber: 1,
      guests: 2,
      salesInstanceStatus: status,
      openedByUserId: ownerUserId,
      openedAsRole: "employee",
    });
  }

  describe("DELETE /api/v1/business/:businessId/sales-points/:salesPointId", () => {
    it("soft-deletes a point, freeing its name and hiding it from the list", async () => {
      const manager = await makeMember(["Manager"]);
      const point = await createPoint(manager.auth);
      const app = await getTestApp();

      const response = await app.inject({
        method: "DELETE",
        url: `${pointsUrl}/${point.id}`,
        headers: testRequestHeaders("DELETE", manager.auth),
      });
      expect(response.statusCode).toBe(204);

      const list = await app.inject({
        method: "GET",
        url: pointsUrl,
        headers: { authorization: manager.auth },
      });
      expect((list.json() as SalesPointView[]).map((p) => p.id)).not.toContain(
        point.id,
      );

      // The freed name is available to a new active point.
      const reuse = await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: createBody,
      });
      expect(reuse.statusCode).toBe(201);

      // History stays on the same record: the row is still there, flagged.
      const stored = await SalesPoint.findById(point.id)
        .setOptions({ includeDeleted: true })
        .lean();
      expect(stored?.deleted).toBe(true);
    });

    it("retires the QR identity so the old code resolves to nothing", async () => {
      const manager = await makeMember(["Manager"]);
      const point = await createPoint(manager.auth);
      const oldQr = point.qrCode;
      const app = await getTestApp();

      const response = await app.inject({
        method: "DELETE",
        url: `${pointsUrl}/${point.id}`,
        headers: testRequestHeaders("DELETE", manager.auth),
      });
      expect(response.statusCode).toBe(204);

      const byOldQr = await SalesPoint.findOne({ qrCode: oldQr })
        .setOptions({ includeDeleted: true })
        .lean();
      expect(byOldQr).toBeNull();

      const stored = await SalesPoint.findById(point.id)
        .setOptions({ includeDeleted: true })
        .lean();
      expect(stored?.qrCode).not.toBe(oldQr);
    });

    it("refuses deletion while a non-Closed staff tab is open, naming the instance", async () => {
      const manager = await makeMember(["Manager"]);
      const point = await createPoint(manager.auth);
      await openTab(point.id, "Occupied");
      const app = await getTestApp();

      const response = await app.inject({
        method: "DELETE",
        url: `${pointsUrl}/${point.id}`,
        headers: testRequestHeaders("DELETE", manager.auth),
      });
      expect(response.statusCode).toBe(409);
      expect(isProblemDetails(response)).toBe(true);
      expect(detail(response)).toBe("Sales point still has an open staff tab.");

      const openInstance = await SalesInstance.findOne({
        salesPointId: new Types.ObjectId(point.id),
      })
        .select("_id")
        .lean();
      expect(errorMessages(response)).toContain(String(openInstance?._id));

      // Still active and still deletable once the tab closes.
      const stored = await SalesPoint.findById(point.id).lean();
      expect(stored?.deleted ?? false).toBe(false);
    });

    it("allows deletion once the only tab is Closed", async () => {
      const manager = await makeMember(["Manager"]);
      const point = await createPoint(manager.auth);
      await openTab(point.id, "Closed");
      const app = await getTestApp();

      const response = await app.inject({
        method: "DELETE",
        url: `${pointsUrl}/${point.id}`,
        headers: testRequestHeaders("DELETE", manager.auth),
      });
      expect(response.statusCode).toBe(204);
    });

    it("returns 404 for an unknown point of this venue", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "DELETE",
        url: `${pointsUrl}/${new Types.ObjectId()}`,
        headers: testRequestHeaders("DELETE", manager.auth),
      });
      expect(response.statusCode).toBe(404);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("returns 404 for an already-deleted point", async () => {
      const manager = await makeMember(["Manager"]);
      const point = await createPoint(manager.auth);
      const app = await getTestApp();
      await app.inject({
        method: "DELETE",
        url: `${pointsUrl}/${point.id}`,
        headers: testRequestHeaders("DELETE", manager.auth),
      });
      const again = await app.inject({
        method: "DELETE",
        url: `${pointsUrl}/${point.id}`,
        headers: testRequestHeaders("DELETE", manager.auth),
      });
      expect(again.statusCode).toBe(404);
    });

    it("writes no audit entry and no in-app notification", async () => {
      const manager = await makeMember(["Manager"]);
      const point = await createPoint(manager.auth);
      const app = await getTestApp();
      await app.inject({
        method: "DELETE",
        url: `${pointsUrl}/${point.id}`,
        headers: testRequestHeaders("DELETE", manager.auth),
      });
      expect(await AuditEntry.countDocuments()).toBe(0);
      expect(await Notification.countDocuments()).toBe(0);
    });

    it.each(["employee", "supervisor"] as const)(
      "refuses a %s delete",
      async (layer) => {
        const manager = await makeMember(["Manager"]);
        const point = await createPoint(manager.auth);
        const role = layer === "employee" ? "Waiter" : "Supervisor";
        const member = await makeMember([role]);
        const app = await getTestApp();
        const response = await app.inject({
          method: "DELETE",
          url: `${pointsUrl}/${point.id}`,
          headers: testRequestHeaders("DELETE", member.auth),
        });
        expect(response.statusCode).toBe(403);
        expect(isProblemDetails(response)).toBe(true);

        const stored = await SalesPoint.findById(point.id).lean();
        expect(stored?.deleted ?? false).toBe(false);
      },
    );

    it("refuses a customer with no venue access", async () => {
      const manager = await makeMember(["Manager"]);
      const point = await createPoint(manager.auth);
      const customer = await makeUser("Guest", "Customer");
      const app = await getTestApp();
      const response = await app.inject({
        method: "DELETE",
        url: `${pointsUrl}/${point.id}`,
        headers: testRequestHeaders("DELETE", customer.auth),
      });
      expect(response.statusCode).toBe(403);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("cannot delete another venue's point (invisible under this venue)", async () => {
      const manager = await makeMember(["Manager"]);
      const other = await createTestOwnerCompany();
      const otherBusiness = await createTestBusiness({
        companyId: other.company._id,
        tradeName: "Other Venue",
        currencyTrade: "USD",
        taxNumber: `TAX-${new Types.ObjectId()}`,
        address: validAddress,
      });
      const otherAuth = await generateTestToken({
        id: other.user._id.toString(),
        email: `owner-${other.user._id}@test.com`,
        type: "user",
        role: "Customer",
      });
      const app = await getTestApp();
      const foreign = await app.inject({
        method: "POST",
        url: `/api/v1/business/${otherBusiness._id}/sales-points`,
        headers: testRequestHeaders("POST", otherAuth),
        payload: createBody,
      });
      const foreignId = (foreign.json() as SalesPointView).id;

      const underOwn = await app.inject({
        method: "DELETE",
        url: `${pointsUrl}/${foreignId}`,
        headers: testRequestHeaders("DELETE", manager.auth),
      });
      expect(underOwn.statusCode).toBe(404);

      const crossVenue = await app.inject({
        method: "DELETE",
        url: `/api/v1/business/${otherBusiness._id}/sales-points/${foreignId}`,
        headers: testRequestHeaders("DELETE", manager.auth),
      });
      expect(crossVenue.statusCode).toBe(403);
    });
  });

  describe("POST /api/v1/business/:businessId/sales-points/:salesPointId/reactivate", () => {
    async function deletePoint(auth: string, id: string): Promise<void> {
      const app = await getTestApp();
      const response = await app.inject({
        method: "DELETE",
        url: `${pointsUrl}/${id}`,
        headers: testRequestHeaders("DELETE", auth),
      });
      expect(response.statusCode).toBe(204);
    }

    it("restores the same record and returns it to the ordinary list", async () => {
      const manager = await makeMember(["Manager"]);
      const point = await createPoint(manager.auth);
      await deletePoint(manager.auth, point.id);
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: `${pointsUrl}/${point.id}/reactivate`,
        headers: testRequestHeaders("POST", manager.auth),
      });
      expect(response.statusCode).toBe(200);
      expect(isJson(response)).toBe(true);
      const body = response.json() as SalesPointView;
      expect(body.id).toBe(point.id);
      expect(body.salesPointName).toBe(point.salesPointName);
      expect(body.deleted).toBe(false);

      const list = await app.inject({
        method: "GET",
        url: pointsUrl,
        headers: { authorization: manager.auth },
      });
      expect((list.json() as SalesPointView[]).map((p) => p.id)).toContain(
        point.id,
      );
    });

    it("refuses reactivation while another active point holds the name", async () => {
      const manager = await makeMember(["Manager"]);
      const point = await createPoint(manager.auth);
      await deletePoint(manager.auth, point.id);
      // Re-create an active point with the freed name.
      await createPoint(manager.auth);
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: `${pointsUrl}/${point.id}/reactivate`,
        headers: testRequestHeaders("POST", manager.auth),
      });
      expect(response.statusCode).toBe(409);
      expect(isProblemDetails(response)).toBe(true);
      expect(detail(response)).toBe(
        "A sales point with this name already exists for this venue.",
      );

      const stored = await SalesPoint.findById(point.id)
        .setOptions({ includeDeleted: true })
        .lean();
      expect(stored?.deleted).toBe(true);
    });

    it("returns 404 for a point that is not deleted", async () => {
      const manager = await makeMember(["Manager"]);
      const point = await createPoint(manager.auth);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: `${pointsUrl}/${point.id}/reactivate`,
        headers: testRequestHeaders("POST", manager.auth),
      });
      expect(response.statusCode).toBe(404);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("rejects unknown fields in the body", async () => {
      const manager = await makeMember(["Manager"]);
      const point = await createPoint(manager.auth);
      await deletePoint(manager.auth, point.id);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: `${pointsUrl}/${point.id}/reactivate`,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { extra: true },
      });
      expect(response.statusCode).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
    });

    it.each(["employee", "supervisor"] as const)(
      "refuses a %s reactivate",
      async (layer) => {
        const manager = await makeMember(["Manager"]);
        const point = await createPoint(manager.auth);
        await deletePoint(manager.auth, point.id);
        const role = layer === "employee" ? "Waiter" : "Supervisor";
        const member = await makeMember([role]);
        const app = await getTestApp();
        const response = await app.inject({
          method: "POST",
          url: `${pointsUrl}/${point.id}/reactivate`,
          headers: testRequestHeaders("POST", member.auth),
        });
        expect(response.statusCode).toBe(403);
        expect(isProblemDetails(response)).toBe(true);
      },
    );

    it("cannot reactivate another venue's point", async () => {
      const manager = await makeMember(["Manager"]);
      const point = await createPoint(manager.auth);
      await deletePoint(manager.auth, point.id);
      const other = await createTestOwnerCompany();
      const otherBusiness = await createTestBusiness({
        companyId: other.company._id,
        tradeName: "Other Venue",
        currencyTrade: "USD",
        taxNumber: `TAX-${new Types.ObjectId()}`,
        address: validAddress,
      });
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: `/api/v1/business/${otherBusiness._id}/sales-points/${point.id}/reactivate`,
        headers: testRequestHeaders("POST", manager.auth),
      });
      expect(response.statusCode).toBe(403);
      expect(isProblemDetails(response)).toBe(true);
    });
  });

  describe("GET include-deleted authoring reads", () => {
    it("hides deleted points by default and includes them on request", async () => {
      const manager = await makeMember(["Manager"]);
      const point = await createPoint(manager.auth);
      const app = await getTestApp();
      await app.inject({
        method: "DELETE",
        url: `${pointsUrl}/${point.id}`,
        headers: testRequestHeaders("DELETE", manager.auth),
      });

      const active = await app.inject({
        method: "GET",
        url: pointsUrl,
        headers: { authorization: manager.auth },
      });
      expect((active.json() as SalesPointView[]).map((p) => p.id)).not.toContain(
        point.id,
      );

      const withDeleted = await app.inject({
        method: "GET",
        url: `${pointsUrl}?includeDeleted=true`,
        headers: { authorization: manager.auth },
      });
      expect(withDeleted.statusCode).toBe(200);
      const rows = withDeleted.json() as SalesPointView[];
      const deletedRow = rows.find((p) => p.id === point.id);
      expect(deletedRow?.deleted).toBe(true);
    });
  });

  describe("retired unscoped salesPoints surfaces", () => {
    it("refuses the vanished cross-venue list", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/salesPoints",
        headers: { authorization: manager.auth },
      });

      expect(response.statusCode).toBe(404);
    });
  });

  describe("attempt idempotency", () => {
    it("requires a key on create, replays the first point, and keeps a new-key name collision a conflict", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();

      const { first } = await expectIdempotentReplay({
        inject: (options) => app.inject(options),
        request: {
          method: "POST",
          url: pointsUrl,
          authorization: manager.auth,
          payload: createBody,
        },
        key: "sales-point-create-retry",
        expectedStatus: 201,
        differentPayload: {
          salesPointName: "Table 2",
          salesPointType: "table",
        },
        readState: () =>
          SalesPoint.countDocuments({
            businessId,
            salesPointName: "Table 1",
          }),
      });
      expect(first.json()).toMatchObject({ salesPointName: "Table 1" });

      const collision = await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: createBody,
      });
      expect(collision.statusCode).toBe(409);
      expect(isProblemDetails(collision)).toBe(true);
      await expect(
        SalesPoint.countDocuments({
          businessId,
          salesPointName: "Table 1",
        }),
      ).resolves.toBe(1);
    });

    it("replays delete and reactivate retries", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const point = await createPoint(manager.auth);
      const deletedState = async (): Promise<boolean> => {
        const doc = await SalesPoint.findById(point.id)
          .setOptions({ includeDeleted: true })
          .select("deleted")
          .lean();
        return doc?.deleted === true;
      };

      await expectIdempotentReplay({
        inject: (options) => app.inject(options),
        request: {
          method: "DELETE",
          url: `${pointsUrl}/${point.id}`,
          authorization: manager.auth,
        },
        key: "sales-point-delete-retry",
        expectedStatus: 204,
        readState: deletedState,
      });

      await expectIdempotentReplay({
        inject: (options) => app.inject(options),
        request: {
          method: "POST",
          url: `${pointsUrl}/${point.id}/reactivate`,
          authorization: manager.auth,
        },
        key: "sales-point-reactivate-retry",
        expectedStatus: 200,
        readState: deletedState,
      });
    });

    it("requires a key on QR reissue and a retry returns the same new QR identity", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const point = await createPoint(manager.auth);

      const { first, stateAfterFirst } = await expectIdempotentReplay({
        inject: (options) => app.inject(options),
        request: {
          method: "POST",
          url: `${pointsUrl}/${point.id}/reissue-qr`,
          authorization: manager.auth,
        },
        key: "sales-point-reissue-retry",
        expectedStatus: 200,
        readState: async () => {
          const doc = await SalesPoint.findById(point.id)
            .select("qrCode")
            .lean();
          return doc?.qrCode;
        },
      });
      const body = first.json() as SalesPointView;
      expect(body.qrCode).not.toBe(point.qrCode);
      expect(stateAfterFirst).toBe(body.qrCode);
    });

    it("keeps field edits natural repeats without a key", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const point = await createPoint(manager.auth);
      const edit = {
        salesPointName: "Table 1",
        salesPointType: "table",
        selfOrdering: false,
      };

      for (let i = 0; i < 2; i += 1) {
        const response = await app.inject({
          method: "PATCH",
          url: `${pointsUrl}/${point.id}`,
          headers: { authorization: manager.auth },
          payload: edit,
        });
        expect(response.statusCode).toBe(200);
        expect(isJson(response)).toBe(true);
      }

      const keyedEdit = await app.inject({
        method: "PATCH",
        url: `${pointsUrl}/${point.id}`,
        headers: {
          authorization: manager.auth,
          "Idempotency-Key": "sales-point-natural-key",
        },
        payload: edit,
      });
      expect(keyedEdit.statusCode).toBe(200);
      expect(keyedEdit.headers["idempotency-key"]).toBe(
        "sales-point-natural-key",
      );
    });
  });
});
