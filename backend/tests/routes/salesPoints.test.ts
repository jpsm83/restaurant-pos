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
import AuditEntry from "../../src/models/auditEntry.ts";
import Employee from "../../src/models/employee.ts";
import Notification from "../../src/models/notification.ts";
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
        headers: { authorization: manager.auth },
        payload: createBody,
      });
      await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: { authorization: manager.auth },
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
        headers: { authorization: otherAuth },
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
        headers: { authorization: manager.auth },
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
        headers: { authorization: manager.auth },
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
        headers: { authorization: manager.auth },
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
        headers: { authorization: ownerAuth },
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
        headers: { authorization: admin.auth },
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
        headers: { authorization: manager.auth },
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
        headers: { authorization: manager.auth },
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
        headers: { authorization: manager.auth },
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
        headers: { authorization: manager.auth },
        payload: createBody,
      });
      const duplicate = await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: { authorization: manager.auth },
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
        headers: { authorization: manager.auth },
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
        headers: { authorization: manager.auth },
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
        headers: { authorization: otherAuth },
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
          headers: { authorization: manager.auth },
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
        headers: { authorization: manager.auth },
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
        headers: { authorization: manager.auth },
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
        headers: { authorization: manager.auth },
        payload: { salesPointName: "Table 9" },
      });
      expect(missingType.statusCode).toBe(400);
      expect(isProblemDetails(missingType)).toBe(true);
      expect(await SalesPoint.countDocuments()).toBe(0);

      const missingName = await app.inject({
        method: "POST",
        url: pointsUrl,
        headers: { authorization: manager.auth },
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
        headers: { authorization: manager.auth },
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
          headers: { authorization: member.auth },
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
        headers: { authorization: customer.auth },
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
        headers: { authorization: manager.auth },
        payload: createBody,
      });

      expect(response.statusCode).toBe(403);
      expect(isProblemDetails(response)).toBe(true);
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
});
