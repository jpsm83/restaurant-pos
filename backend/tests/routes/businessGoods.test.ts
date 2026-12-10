/**
 * Venue-scoped business goods HTTP seam.
 *
 * Failures are RFC 9457 `application/problem+json`. Successes assert status,
 * content type, and body. Venue rules live here; schema coercion lives in
 * schema tests.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { Types } from "mongoose";
import type { SubcategoryTree } from "restaurant-pos-packages/interfaces/ISubcategory";

import { generateTestToken, getTestApp } from "../setup.ts";
import AuditEntry from "../../src/models/auditEntry.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import Employee from "../../src/models/employee.ts";
import Notification from "../../src/models/notification.ts";
import User from "../../src/models/user.ts";
import {
  createTestBusiness,
  createTestBusinessGood,
  createTestOwnerCompany,
} from "../helpers/fixtures.ts";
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
  email: string;
  auth: string;
};

function isJson(response: { headers: Record<string, unknown> }): boolean {
  return String(response.headers["content-type"]).includes("application/json");
}

describe("Business goods routes", () => {
  let businessId: Types.ObjectId;
  let ownerAuth: string;
  let goodsUrl: string;
  let starterId: string;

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

  async function seedStarter(): Promise<string> {
    const app = await getTestApp();
    const response = await app.inject({
      method: "GET",
      url: `/api/v1/business/${businessId}/subcategories`,
      headers: { authorization: ownerAuth },
    });
    const tree = response.json() as SubcategoryTree;
    const food = tree.categories.find((entry) => entry.mainCategory === "Food");
    const starter = food?.nodes.find((node) => node.label === "Starter");
    if (!starter) {
      throw new Error("Expected seeded Starter node");
    }
    return starter.id;
  }

  function createPayload(overrides: Record<string, unknown> = {}) {
    return {
      name: "Cheese Burger",
      keyword: "burger",
      mainCategory: "Food",
      subcategoryId: starterId,
      taxCategory: "Food",
      sellingPrice: 12.99,
      preparationTime: 8,
      onMenu: true,
      addOn: false,
      ...overrides,
    };
  }

  beforeEach(async () => {
    const owner = await createTestOwnerCompany();
    ownerAuth = await generateTestToken({
      id: owner.user._id.toString(),
      email: `owner-${owner.user._id}@test.com`,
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
    goodsUrl = `/api/v1/business/${businessId}/goods`;
    starterId = await seedStarter();
  });

  describe("GET /api/v1/business/:businessId/goods", () => {
    it("returns an empty collection when the venue has no goods", async () => {
      const app = await getTestApp();
      const response = await app.inject({
        method: "GET",
        url: goodsUrl,
        headers: { authorization: ownerAuth },
      });

      expect(response.statusCode).toBe(200);
      expect(isJson(response)).toBe(true);
      expect(response.json()).toEqual([]);
    });

    it("refuses an unauthenticated read", async () => {
      const app = await getTestApp();
      const response = await app.inject({ method: "GET", url: goodsUrl });

      expect(response.statusCode).toBe(401);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("refuses a caller with no membership or ownership", async () => {
      const outsider = await makeUser();
      const app = await getTestApp();
      const response = await app.inject({
        method: "GET",
        url: goodsUrl,
        headers: { authorization: outsider.auth },
      });

      expect(response.statusCode).toBe(403);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("does not list another venue's goods", async () => {
      const other = await createTestOwnerCompany();
      const otherBusiness = await createTestBusiness({
        companyId: other.company._id,
        tradeName: "Other Venue",
        currencyTrade: "USD",
        taxNumber: `TAX-${new Types.ObjectId()}`,
        address: validAddress,
      });
      await createTestBusinessGood({
        businessId: otherBusiness._id,
        subcategoryId: starterId,
        name: "Secret Soup",
      });
      const app = await getTestApp();
      const response = await app.inject({
        method: "GET",
        url: goodsUrl,
        headers: { authorization: ownerAuth },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual([]);
    });

    it("lists authoring fields for a manager including off-menu goods, ordered by name then id", async () => {
      const manager = await makeMember(["Manager"]);
      const zebra = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Zebra stew",
        onMenu: false,
      });
      const apple = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Apple tart",
        keyword: "tart",
        taxCategory: "Food",
        addOn: true,
      });
      const app = await getTestApp();
      const response = await app.inject({
        method: "GET",
        url: goodsUrl,
        headers: { authorization: manager.auth },
      });

      expect(response.statusCode).toBe(200);
      expect(isJson(response)).toBe(true);
      const body = response.json() as Array<Record<string, unknown>>;
      expect(body.map((row) => row.name)).toEqual(["Apple tart", "Zebra stew"]);
      expect(body[0]).toMatchObject({
        id: String(apple._id),
        keyword: "tart",
        taxCategory: "Food",
        onMenu: true,
        addOn: true,
        availability: "Available",
        subcategory: { id: starterId, label: "Starter", mainCategory: "Food" },
      });
      expect(body[0]).not.toHaveProperty("costPrice");
      expect(body[0]).not.toHaveProperty("ingredients");
      expect(body[0]).not.toHaveProperty("allergens");
      expect(body[1]).toMatchObject({ id: String(zebra._id), onMenu: false });
    });

    it("lets an employee see on-menu goods only with the staff projection", async () => {
      const employee = await makeMember(["Waiter"]);
      await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Hidden pie",
        onMenu: false,
      });
      await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "House salad",
        description: "Leaves",
        availability: "Sold out",
      });
      const app = await getTestApp();
      const response = await app.inject({
        method: "GET",
        url: goodsUrl,
        headers: { authorization: employee.auth },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json() as Array<Record<string, unknown>>;
      expect(body).toHaveLength(1);
      expect(body[0]).toMatchObject({
        name: "House salad",
        description: "Leaves",
        mainCategory: "Food",
        subcategoryLabel: "Starter",
        addOn: false,
        availability: "Sold out",
      });
      expect(body[0]).not.toHaveProperty("keyword");
      expect(body[0]).not.toHaveProperty("taxCategory");
      expect(body[0]).not.toHaveProperty("costPrice");
      expect(body[0]).not.toHaveProperty("onMenu");
    });

    it("lets a supervisor see on-menu goods only with the staff projection", async () => {
      const supervisor = await makeMember(["Supervisor"]);
      await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Backstock sauce",
        onMenu: false,
      });
      await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Soup of the day",
        availability: "Manually unavailable",
      });
      const app = await getTestApp();
      const response = await app.inject({
        method: "GET",
        url: goodsUrl,
        headers: { authorization: supervisor.auth },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json() as Array<Record<string, unknown>>;
      expect(body).toHaveLength(1);
      expect(body[0]).toMatchObject({
        name: "Soup of the day",
        subcategoryLabel: "Starter",
        availability: "Manually unavailable",
      });
      expect(body[0]).not.toHaveProperty("keyword");
      expect(body[0]).not.toHaveProperty("taxCategory");
      expect(body[0]).not.toHaveProperty("onMenu");
    });

    it("filters the authoring list to add-ons", async () => {
      const manager = await makeMember(["Manager"]);
      await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Burger",
        addOn: false,
      });
      await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Extra cheese",
        addOn: true,
      });
      const app = await getTestApp();
      const response = await app.inject({
        method: "GET",
        url: `${goodsUrl}?addOn=true`,
        headers: { authorization: manager.auth },
      });

      expect(response.statusCode).toBe(200);
      expect(
        (response.json() as Array<{ name: string }>).map((row) => row.name),
      ).toEqual(["Extra cheese"]);
    });

    it("refuses includeDeleted for an employee", async () => {
      const employee = await makeMember(["Waiter"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "GET",
        url: `${goodsUrl}?includeDeleted=true`,
        headers: { authorization: employee.auth },
      });

      expect(response.statusCode).toBe(403);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("lets a manager include soft-deleted goods when includeDeleted is true", async () => {
      const manager = await makeMember(["Manager"]);
      await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Live taco",
      });
      await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Retired taco",
        deleted: true,
      });
      const app = await getTestApp();

      const activeOnly = await app.inject({
        method: "GET",
        url: goodsUrl,
        headers: { authorization: manager.auth },
      });
      expect(activeOnly.statusCode).toBe(200);
      expect(
        (activeOnly.json() as Array<{ name: string }>).map((row) => row.name),
      ).toEqual(["Live taco"]);

      const withDeleted = await app.inject({
        method: "GET",
        url: `${goodsUrl}?includeDeleted=true`,
        headers: { authorization: manager.auth },
      });
      expect(withDeleted.statusCode).toBe(200);
      expect(
        (withDeleted.json() as Array<{ name: string }>).map((row) => row.name),
      ).toEqual(["Live taco", "Retired taco"]);
    });
  });

  describe("POST /api/v1/business/:businessId/goods", () => {
    it("creates a complete simple good as Available with zero components", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: goodsUrl,
        headers: { authorization: manager.auth },
        payload: createPayload({ description: "Grilled" }),
      });

      expect(response.statusCode).toBe(201);
      expect(isJson(response)).toBe(true);
      const body = response.json() as Record<string, unknown>;
      expect(body).toMatchObject({
        name: "Cheese Burger",
        keyword: "burger",
        taxCategory: "Food",
        sellingPrice: 12.99,
        preparationTime: 8,
        onMenu: true,
        addOn: false,
        availability: "Available",
        description: "Grilled",
        subcategory: { id: starterId, label: "Starter" },
      });
      expect(body).not.toHaveProperty("ingredients");
      expect(body).not.toHaveProperty("costPrice");
      const stored = await BusinessGood.findById(body.id).lean();
      expect(stored?.ingredients).toEqual([]);
      expect(stored?.availability).toBe("Available");
      expect(await AuditEntry.countDocuments()).toBe(0);
      expect(await Notification.countDocuments()).toBe(0);
    });

    it("stores nothing when validation fails", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: goodsUrl,
        headers: { authorization: manager.auth },
        payload: createPayload({ name: "" }),
      });

      expect(response.statusCode).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
      expect(await BusinessGood.countDocuments()).toBe(0);
    });

    it("stores a blank description as absent", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: goodsUrl,
        headers: { authorization: manager.auth },
        payload: createPayload({ description: "   " }),
      });

      expect(response.statusCode).toBe(201);
      const body = response.json() as Record<string, unknown>;
      expect(body).not.toHaveProperty("description");
      const stored = await BusinessGood.findById(body.id).lean();
      expect(stored?.description).toBeUndefined();
    });

    it("rejects a payload that sends composition or cost fields", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: goodsUrl,
        headers: { authorization: manager.auth },
        payload: createPayload({ ingredients: [], costPrice: 3 }),
      });

      expect(response.statusCode).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
      expect(await BusinessGood.countDocuments()).toBe(0);
    });

    it("rejects a client paymentId", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: goodsUrl,
        headers: { authorization: manager.auth },
        payload: createPayload({ paymentId: "pay-1" }),
      });

      expect(response.statusCode).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("rejects a duplicate active name on the same venue and allows it on another venue and a deleted good", async () => {
      const manager = await makeMember(["Manager"]);
      await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Cheese Burger",
      });
      const app = await getTestApp();
      const duplicate = await app.inject({
        method: "POST",
        url: goodsUrl,
        headers: { authorization: manager.auth },
        payload: createPayload(),
      });
      expect(duplicate.statusCode).toBe(409);
      expect(isProblemDetails(duplicate)).toBe(true);

      await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Retired Burger",
        deleted: true,
      });
      const reuse = await app.inject({
        method: "POST",
        url: goodsUrl,
        headers: { authorization: manager.auth },
        payload: createPayload({ name: "Retired Burger" }),
      });
      expect(reuse.statusCode).toBe(201);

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
      const otherTree = await app.inject({
        method: "GET",
        url: `/api/v1/business/${otherBusiness._id}/subcategories`,
        headers: { authorization: otherAuth },
      });
      const otherStarter = (
        otherTree.json() as SubcategoryTree
      ).categories
        .find((entry) => entry.mainCategory === "Food")
        ?.nodes.find((node) => node.label === "Starter")?.id;
      const otherCreate = await app.inject({
        method: "POST",
        url: `/api/v1/business/${otherBusiness._id}/goods`,
        headers: { authorization: otherAuth },
        payload: createPayload({ subcategoryId: otherStarter }),
      });
      expect(otherCreate.statusCode).toBe(201);
    });

    it("rejects a subcategory from another main category or venue", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const tree = await app.inject({
        method: "GET",
        url: `/api/v1/business/${businessId}/subcategories`,
        headers: { authorization: manager.auth },
      });
      const beer = (tree.json() as SubcategoryTree).categories
        .find((entry) => entry.mainCategory === "Beverage")
        ?.nodes.find((node) => node.label === "Beer")?.id;
      const mismatch = await app.inject({
        method: "POST",
        url: goodsUrl,
        headers: { authorization: manager.auth },
        payload: createPayload({ subcategoryId: beer }),
      });
      expect(mismatch.statusCode).toBe(400);
      expect(isProblemDetails(mismatch)).toBe(true);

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
      const otherTree = await app.inject({
        method: "GET",
        url: `/api/v1/business/${otherBusiness._id}/subcategories`,
        headers: { authorization: otherAuth },
      });
      const otherStarter = (
        otherTree.json() as SubcategoryTree
      ).categories
        .find((entry) => entry.mainCategory === "Food")
        ?.nodes.find((node) => node.label === "Starter")?.id;
      const foreign = await app.inject({
        method: "POST",
        url: goodsUrl,
        headers: { authorization: manager.auth },
        payload: createPayload({ subcategoryId: otherStarter }),
      });
      expect(foreign.statusCode).toBe(400);
      expect(isProblemDetails(foreign)).toBe(true);
    });

    it("refuses create for an employee", async () => {
      const employee = await makeMember(["Waiter"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: goodsUrl,
        headers: { authorization: employee.auth },
        payload: createPayload(),
      });

      expect(response.statusCode).toBe(403);
      expect(isProblemDetails(response)).toBe(true);
      expect(await BusinessGood.countDocuments()).toBe(0);
    });
  });

  describe("GET /api/v1/business/:businessId/goods/:businessGoodId", () => {
    it("returns not-found for a missing good", async () => {
      const app = await getTestApp();
      const response = await app.inject({
        method: "GET",
        url: `${goodsUrl}/${new Types.ObjectId()}`,
        headers: { authorization: ownerAuth },
      });

      expect(response.statusCode).toBe(404);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("hides an off-menu good from an employee", async () => {
      const employee = await makeMember(["Waiter"]);
      const good = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Off menu",
        onMenu: false,
      });
      const app = await getTestApp();
      const response = await app.inject({
        method: "GET",
        url: `${goodsUrl}/${good._id}`,
        headers: { authorization: employee.auth },
      });

      expect(response.statusCode).toBe(404);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("hydrates a legacy available=false document as Manually unavailable with no work day", async () => {
      const good = await BusinessGood.create({
        businessId,
        name: "Old soup",
        keyword: "soup",
        mainCategory: "Food",
        onMenu: true,
        available: false,
        sellingPrice: 9,
        deliveryTime: 12,
      });
      const app = await getTestApp();
      const response = await app.inject({
        method: "GET",
        url: `${goodsUrl}/${good._id}`,
        headers: { authorization: ownerAuth },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json() as Record<string, unknown>;
      expect(body).toMatchObject({
        availability: "Manually unavailable",
        preparationTime: 12,
      });
      // No invented tax category or work-day stamp; #375 auto-clear keys on work day.
      expect(body).not.toHaveProperty("taxCategory");
      expect(body).not.toHaveProperty("manualUnavailableWorkDay");
      const stored = await BusinessGood.findById(good._id).lean();
      expect(stored?.availability).toBe("Manually unavailable");
      expect(stored?.preparationTime).toBe(12);
      expect(stored).not.toHaveProperty("manualUnavailableWorkDay");
    });

    it("hydrates a legacy available true or missing flag as Available on first read", async () => {
      const trueFlag = await BusinessGood.create({
        businessId,
        name: "Legacy true",
        keyword: "true",
        mainCategory: "Food",
        onMenu: true,
        available: true,
        sellingPrice: 5,
      });
      const missingFlagId = new Types.ObjectId();
      await BusinessGood.collection.insertOne({
        _id: missingFlagId,
        businessId,
        name: "Legacy missing",
        keyword: "missing",
        mainCategory: "Food",
        onMenu: true,
        sellingPrice: 6,
        deleted: false,
      });
      const app = await getTestApp();

      const trueResponse = await app.inject({
        method: "GET",
        url: `${goodsUrl}/${trueFlag._id}`,
        headers: { authorization: ownerAuth },
      });
      expect(trueResponse.statusCode).toBe(200);
      expect(trueResponse.json()).toMatchObject({ availability: "Available" });
      expect(
        (await BusinessGood.findById(trueFlag._id).lean())?.availability,
      ).toBe("Available");

      const missingResponse = await app.inject({
        method: "GET",
        url: `${goodsUrl}/${missingFlagId}`,
        headers: { authorization: ownerAuth },
      });
      expect(missingResponse.statusCode).toBe(200);
      expect(missingResponse.json()).toMatchObject({ availability: "Available" });
      expect(
        (await BusinessGood.findById(missingFlagId).lean())?.availability,
      ).toBe("Available");
    });
  });

  describe("retired unscoped catalogue", () => {
    it("does not register the old businessGoods catalogue", async () => {
      const app = await getTestApp();
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/businessGoods",
        headers: { authorization: ownerAuth },
      });
      expect(response.statusCode).toBe(404);
    });
  });
});
