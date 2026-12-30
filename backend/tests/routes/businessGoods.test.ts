/**
 * Venue-scoped business goods HTTP seam.
 *
 * Failures are RFC 9457 `application/problem+json`. Successes assert status,
 * content type, and body. Venue rules live here; schema coercion lives in
 * schema tests.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";

const uploadFilesCloudinaryMock = vi.hoisted(() => {
  let n = 0;
  const fn = vi.fn(async ({ filesArr }: { filesArr: unknown[] }) => {
    return filesArr.map(
      () =>
        `https://res.cloudinary.com/demo/image/upload/pos/business/goods/good-${++n}.jpg`,
    );
  });
  return fn;
});
const deleteFilesCloudinaryMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue(true),
);

vi.mock("../../src/cloudinary/uploadFilesCloudinary.ts", () => ({
  default: uploadFilesCloudinaryMock,
}));
vi.mock("../../src/cloudinary/deleteFilesCloudinary.ts", () => ({
  default: deleteFilesCloudinaryMock,
}));

import { Types } from "mongoose";
import type { SubcategoryTree } from "restaurant-pos-packages/interfaces/ISubcategory";

import { generateTestToken, getTestApp } from "../setup.ts";
import {
  expectIdempotentReplay,
  testRequestHeaders,
} from "../helpers/idempotency.ts";
import AttemptIdempotency from "../../src/models/attemptIdempotency.ts";
import AuditEntry from "../../src/models/auditEntry.ts";
import Business from "../../src/models/business.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import Employee from "../../src/models/employee.ts";
import Notification from "../../src/models/notification.ts";
import Order from "../../src/models/order.ts";
import Promotion from "../../src/models/promotion.ts";
import User from "../../src/models/user.ts";
import {
  createTestBusiness,
  createTestBusinessGood,
  createTestOwnerCompany,
} from "../helpers/fixtures.ts";
import { isProblemDetails } from "../helpers/problemDetails.ts";
import { BUSINESS_GOOD_IMAGE_FIELD } from "../../src/businessGoods/goodImages.ts";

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
      choiceGroupIds: [],
      ...overrides,
    };
  }

  beforeEach(async () => {
    uploadFilesCloudinaryMock.mockClear();
    deleteFilesCloudinaryMock.mockClear();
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

  function appendGoodFields(
    form: FormData,
    overrides: Record<string, unknown> = {},
  ): FormData {
    const payload = createPayload(overrides);
    for (const [key, value] of Object.entries(payload)) {
      if (value === undefined) continue;
      if (typeof value === "string") {
        form.append(key, value);
      } else if (typeof value === "object") {
        form.append(key, JSON.stringify(value));
      } else {
        form.append(key, String(value));
      }
    }
    return form;
  }

  function appendImage(form: FormData, name = "dish.png"): void {
    form.append(
      BUSINESS_GOOD_IMAGE_FIELD,
      new Blob(["image-bytes"], { type: "image/png" }),
      name,
    );
  }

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
      await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Mushroom risotto",
        ingredients: [
          {
            supplierGoodId: new Types.ObjectId(),
            measurementUnit: "g",
            requiredQuantity: 100,
          },
        ],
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
      expect(body.map((row) => row.name)).toEqual([
        "Apple tart",
        "Mushroom risotto",
        "Zebra stew",
      ]);
      expect(body[0]).toMatchObject({
        id: String(apple._id),
        keyword: "tart",
        taxCategory: "Food",
        onMenu: true,
        addOn: true,
        availability: "Available",
        simple: true,
        subcategory: { id: starterId, label: "Starter", mainCategory: "Food" },
      });
      expect(body[0]).not.toHaveProperty("costPrice");
      expect(body[0]).not.toHaveProperty("ingredients");
      expect(body[0]).not.toHaveProperty("allergens");
      expect(body[1]).toMatchObject({ name: "Mushroom risotto", simple: false });
      expect(body[1]).not.toHaveProperty("ingredients");
      expect(body[2]).toMatchObject({ id: String(zebra._id), onMenu: false });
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
      const rows = withDeleted.json() as Array<{
        name: string;
        deleted?: true;
      }>;
      expect(rows.map((row) => row.name)).toEqual([
        "Live taco",
        "Retired taco",
      ]);
      expect(rows.find((row) => row.name === "Live taco")?.deleted).toBeUndefined();
      expect(rows.find((row) => row.name === "Retired taco")?.deleted).toBe(true);
    });

    it("omits soft-deleted goods from the employee catalogue", async () => {
      const employee = await makeMember(["Waiter"]);
      const active = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Active Dish",
      });
      const deleted = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Gone Dish",
        deleted: true,
      });
      const app = await getTestApp();
      const response = await app.inject({
        method: "GET",
        url: goodsUrl,
        headers: { authorization: employee.auth },
      });

      expect(response.statusCode).toBe(200);
      const ids = response.json().map((g: { id: string }) => g.id);
      expect(ids).toContain(String(active._id));
      expect(ids).not.toContain(String(deleted._id));
    });
  });

  describe("POST /api/v1/business/:businessId/goods", () => {
    it("creates a complete simple good as Available with zero components", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: goodsUrl,
        headers: testRequestHeaders("POST", manager.auth),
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
        choiceGroups: [],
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
        headers: testRequestHeaders("POST", manager.auth),
        payload: createPayload({ name: "" }),
      });

      expect(response.statusCode).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
      expect(await BusinessGood.countDocuments()).toBe(0);
    });

    it("leaves no attempt on an access refusal so the same key executes after access is granted", async () => {
      const employee = await makeMember(["Waiter"]);
      const app = await getTestApp();
      const key = "goods-access-refused-once";
      const headers = testRequestHeaders("POST", employee.auth, key);
      const payload = createPayload({ name: "Access Granted Burger" });

      const refused = await app.inject({
        method: "POST",
        url: goodsUrl,
        headers,
        payload,
      });
      expect(refused.statusCode).toBe(403);
      await expect(
        AttemptIdempotency.countDocuments({ key }),
      ).resolves.toBe(0);
      expect(await BusinessGood.countDocuments()).toBe(0);

      await Employee.updateOne(
        { businessId, userId: employee.userId },
        { $set: { allEmployeeRoles: ["Manager"] } },
      );
      const retry = await app.inject({
        method: "POST",
        url: goodsUrl,
        headers,
        payload,
      });
      expect(retry.statusCode, retry.body).toBe(201);
      expect(retry.json()).toMatchObject({ name: "Access Granted Burger" });
      expect(await BusinessGood.countDocuments()).toBe(1);
    });

    it("stores a blank description as absent", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: goodsUrl,
        headers: testRequestHeaders("POST", manager.auth),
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
        headers: testRequestHeaders("POST", manager.auth),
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
        headers: testRequestHeaders("POST", manager.auth),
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
        headers: testRequestHeaders("POST", manager.auth),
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
        headers: testRequestHeaders("POST", manager.auth),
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
        headers: testRequestHeaders("POST", otherAuth),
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
        headers: testRequestHeaders("POST", manager.auth),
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
        headers: testRequestHeaders("POST", manager.auth),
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
        headers: testRequestHeaders("POST", employee.auth),
        payload: createPayload(),
      });

      expect(response.statusCode).toBe(403);
      expect(isProblemDetails(response)).toBe(true);
      expect(await BusinessGood.countDocuments()).toBe(0);
    });

    it("stores ordered choice groups and returns them on manager and staff reads", async () => {
      const manager = await makeMember(["Manager"]);
      const employee = await makeMember(["Waiter"]);
      const app = await getTestApp();
      const spice = await app.inject({
        method: "POST",
        url: `/api/v1/business/${businessId}/choice-groups`,
        headers: testRequestHeaders("POST", manager.auth),
        payload: {
          name: "Spice",
          required: false,
          choices: [{ label: "Mild" }, { label: "Hot" }],
        },
      });
      const doneness = await app.inject({
        method: "POST",
        url: `/api/v1/business/${businessId}/choice-groups`,
        headers: testRequestHeaders("POST", manager.auth),
        payload: {
          name: "Doneness",
          required: true,
          choices: [{ label: "Rare" }, { label: "Medium" }],
        },
      });
      const spiceId = (spice.json() as { id: string }).id;
      const donenessId = (doneness.json() as { id: string }).id;

      const created = await app.inject({
        method: "POST",
        url: goodsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: createPayload({
          choiceGroupIds: [donenessId, spiceId],
        }),
      });
      expect(created.statusCode).toBe(201);
      expect(created.json()).toMatchObject({
        choiceGroups: [
          {
            id: donenessId,
            name: "Doneness",
            required: true,
            choices: [{ label: "Rare" }, { label: "Medium" }],
          },
          {
            id: spiceId,
            name: "Spice",
            required: false,
            choices: [{ label: "Mild" }, { label: "Hot" }],
          },
        ],
      });

      await app.inject({
        method: "PATCH",
        url: `/api/v1/business/${businessId}/choice-groups/${donenessId}`,
        headers: { authorization: manager.auth },
        payload: {
          name: "Doneness",
          required: true,
          choices: [{ label: "Rare" }, { label: "Well done" }],
        },
      });

      const staffList = await app.inject({
        method: "GET",
        url: goodsUrl,
        headers: { authorization: employee.auth },
      });
      expect(staffList.statusCode).toBe(200);
      const staffGood = (
        staffList.json() as Array<{ name: string; choiceGroups: unknown }>
      ).find((row) => row.name === "Cheese Burger");
      expect(staffGood?.choiceGroups).toEqual([
        {
          id: donenessId,
          name: "Doneness",
          required: true,
          choices: [{ label: "Rare" }, { label: "Well done" }],
        },
        {
          id: spiceId,
          name: "Spice",
          required: false,
          choices: [{ label: "Mild" }, { label: "Hot" }],
        },
      ]);
    });

    it("rejects duplicate and other-venue choice group assignment", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const group = await app.inject({
        method: "POST",
        url: `/api/v1/business/${businessId}/choice-groups`,
        headers: testRequestHeaders("POST", manager.auth),
        payload: {
          name: "Doneness",
          required: true,
          choices: [{ label: "Rare" }],
        },
      });
      const groupId = (group.json() as { id: string }).id;

      const duplicate = await app.inject({
        method: "POST",
        url: goodsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: createPayload({
          choiceGroupIds: [groupId, groupId],
        }),
      });
      expect(duplicate.statusCode).toBe(400);
      expect(isProblemDetails(duplicate)).toBe(true);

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
      const foreign = await app.inject({
        method: "POST",
        url: `/api/v1/business/${otherBusiness._id}/choice-groups`,
        headers: testRequestHeaders("POST", otherAuth),
        payload: {
          name: "Foreign",
          required: true,
          choices: [{ label: "A" }],
        },
      });
      const foreignId = (foreign.json() as { id: string }).id;
      const crossVenue = await app.inject({
        method: "POST",
        url: goodsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: createPayload({
          name: "Cross Venue Burger",
          choiceGroupIds: [foreignId],
        }),
      });
      expect(crossVenue.statusCode).toBe(400);
      expect(isProblemDetails(crossVenue)).toBe(true);
    });
  });

  describe("PATCH /api/v1/business/:businessId/goods/:businessGoodId", () => {
    async function createGood(
      overrides: Record<string, unknown> = {},
    ): Promise<{ id: string; auth: string }> {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: goodsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: createPayload(overrides),
      });
      expect(response.statusCode).toBe(201);
      return { id: (response.json() as { id: string }).id, auth: manager.auth };
    }

    it("saves the edited fields and a later read returns them", async () => {
      const { id, auth } = await createGood({ description: "Grilled" });
      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${id}`,
        headers: { authorization: auth },
        payload: createPayload({
          name: "Double Burger",
          keyword: "double",
          sellingPrice: 15.5,
          preparationTime: 11,
          onMenu: false,
          addOn: true,
          description: "Two patties",
        }),
      });

      expect(response.statusCode).toBe(200);
      expect(isJson(response)).toBe(true);
      const body = response.json() as Record<string, unknown>;
      expect(body).toMatchObject({
        id,
        name: "Double Burger",
        keyword: "double",
        sellingPrice: 15.5,
        preparationTime: 11,
        onMenu: false,
        addOn: true,
        description: "Two patties",
        subcategory: { id: starterId, label: "Starter" },
      });

      const read = await app.inject({
        method: "GET",
        url: `${goodsUrl}/${id}`,
        headers: { authorization: auth },
      });
      expect(read.statusCode).toBe(200);
      expect(read.json()).toMatchObject({
        name: "Double Burger",
        sellingPrice: 15.5,
        onMenu: false,
        addOn: true,
        description: "Two patties",
      });
    });

    it("leaves availability, images, and stored ingredient lines untouched", async () => {
      const manager = await makeMember(["Manager"]);
      const supplierGoodId = new Types.ObjectId();
      const imageId = new Types.ObjectId();
      const good = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Old Burger",
        availability: "Sold out",
      });
      await BusinessGood.updateOne(
        { _id: good._id },
        {
          $set: {
            ingredients: [
              {
                supplierGoodId,
                measurementUnit: "g",
                requiredQuantity: 200,
                costOfRequiredQuantity: 2.5,
              },
            ],
            costPrice: 2.5,
            allergens: ["Gluten", "Milk"],
            images: [
              { _id: imageId, url: "https://cdn.example/burger.jpg" },
            ],
          },
        },
      );
      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${good._id}`,
        headers: { authorization: manager.auth },
        payload: createPayload({ name: "Renamed Burger" }),
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        name: "Renamed Burger",
        availability: "Sold out",
        images: [
          { id: String(imageId), url: "https://cdn.example/burger.jpg" },
        ],
      });
      const stored = await BusinessGood.findById(good._id).lean();
      expect(stored?.availability).toBe("Sold out");
      expect(stored?.ingredients).toHaveLength(1);
      expect(String(stored?.ingredients?.[0]?.supplierGoodId)).toBe(
        supplierGoodId.toString(),
      );
      expect(stored?.costPrice).toBe(2.5);
      expect(stored?.allergens).toEqual(["Gluten", "Milk"]);
      expect(stored?.images).toHaveLength(1);
      expect(String(stored?.images?.[0]?._id)).toBe(String(imageId));
      expect(stored?.images?.[0]?.url).toBe("https://cdn.example/burger.jpg");
      expect(await AuditEntry.countDocuments()).toBe(0);
      expect(await Notification.countDocuments()).toBe(0);
    });

    it("clears a stored description when the edit omits it", async () => {
      const { id, auth } = await createGood({ description: "Grilled" });
      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${id}`,
        headers: { authorization: auth },
        payload: createPayload({ description: "   " }),
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).not.toHaveProperty("description");
      const stored = await BusinessGood.findById(id).lean();
      expect(stored?.description).toBeUndefined();
    });

    it("saves nothing when validation fails", async () => {
      const { id, auth } = await createGood();
      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${id}`,
        headers: { authorization: auth },
        payload: createPayload({ name: "Renamed", keyword: "" }),
      });

      expect(response.statusCode).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
      const stored = await BusinessGood.findById(id).lean();
      expect(stored?.name).toBe("Cheese Burger");
      expect(stored?.keyword).toBe("burger");
    });

    it("rejects an unknown field and a client paymentId", async () => {
      const { id, auth } = await createGood();
      const app = await getTestApp();

      const unknown = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${id}`,
        headers: { authorization: auth },
        payload: createPayload({ availability: "Sold out" }),
      });
      expect(unknown.statusCode).toBe(400);
      expect(isProblemDetails(unknown)).toBe(true);

      const payment = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${id}`,
        headers: { authorization: auth },
        payload: createPayload({ paymentId: "pay-1" }),
      });
      expect(payment.statusCode).toBe(400);
      expect(isProblemDetails(payment)).toBe(true);

      const stored = await BusinessGood.findById(id).lean();
      expect(stored?.availability).toBe("Available");
    });

    it("rejects a price that carries extra fraction digits for the venue currency", async () => {
      const { id, auth } = await createGood();
      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${id}`,
        headers: { authorization: auth },
        payload: createPayload({ sellingPrice: 12.999 }),
      });

      expect(response.statusCode).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
      expect((await BusinessGood.findById(id).lean())?.sellingPrice).toBe(12.99);
    });

    it("rejects a rename that collides with another active good of the venue", async () => {
      const { id, auth } = await createGood();
      await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Taken Burger",
      });
      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${id}`,
        headers: { authorization: auth },
        payload: createPayload({ name: "Taken Burger" }),
      });

      expect(response.statusCode).toBe(409);
      expect(isProblemDetails(response)).toBe(true);
      expect((await BusinessGood.findById(id).lean())?.name).toBe(
        "Cheese Burger",
      );
    });

    it("allows saving a good under its own unchanged name", async () => {
      const { id, auth } = await createGood();
      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${id}`,
        headers: { authorization: auth },
        payload: createPayload({ sellingPrice: 13.5 }),
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ sellingPrice: 13.5 });
    });

    it("requires a subcategory of the new main category when the category changes", async () => {
      const { id, auth } = await createGood();
      const app = await getTestApp();
      const tree = await app.inject({
        method: "GET",
        url: `/api/v1/business/${businessId}/subcategories`,
        headers: { authorization: auth },
      });
      const beer = (tree.json() as SubcategoryTree).categories
        .find((entry) => entry.mainCategory === "Beverage")
        ?.nodes.find((node) => node.label === "Beer")?.id;

      const mismatch = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${id}`,
        headers: { authorization: auth },
        payload: createPayload({ mainCategory: "Beverage" }),
      });
      expect(mismatch.statusCode).toBe(400);
      expect(isProblemDetails(mismatch)).toBe(true);

      const moved = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${id}`,
        headers: { authorization: auth },
        payload: createPayload({
          mainCategory: "Beverage",
          subcategoryId: beer,
          taxCategory: "Non-alcoholic drinks",
        }),
      });
      expect(moved.statusCode).toBe(200);
      expect(moved.json()).toMatchObject({
        mainCategory: "Beverage",
        subcategory: { id: beer, label: "Beer", mainCategory: "Beverage" },
        taxCategory: "Non-alcoholic drinks",
      });
    });

    it("stores preparation time on a legacy delivery-time document once edited", async () => {
      const manager = await makeMember(["Manager"]);
      const legacy = await BusinessGood.create({
        businessId,
        name: "Legacy soup",
        keyword: "soup",
        mainCategory: "Food",
        subcategoryId: starterId,
        onMenu: true,
        available: false,
        sellingPrice: 9,
        deliveryTime: 12,
      });
      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${legacy._id}`,
        headers: { authorization: manager.auth },
        payload: createPayload({
          name: "Legacy soup",
          keyword: "soup",
          sellingPrice: 9.5,
          preparationTime: 14,
        }),
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        sellingPrice: 9.5,
        preparationTime: 14,
        availability: "Manually unavailable",
      });
      const stored = await BusinessGood.findById(legacy._id).lean();
      expect(stored?.preparationTime).toBe(14);
      // Edit leaves availability unset on the document; the response derives it.
      expect(stored?.availability).toBeUndefined();
      expect(stored?.available).toBe(false);
    });

    it("returns the later save when two managers edit the same good", async () => {
      const { id } = await createGood();
      const first = await makeMember(["Manager"]);
      const second = await makeMember(["Manager"]);
      const app = await getTestApp();

      const firstSave = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${id}`,
        headers: { authorization: first.auth },
        payload: createPayload({ sellingPrice: 20 }),
      });
      expect(firstSave.statusCode).toBe(200);

      const secondSave = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${id}`,
        headers: { authorization: second.auth },
        payload: createPayload({ sellingPrice: 21 }),
      });
      expect(secondSave.statusCode).toBe(200);

      const read = await app.inject({
        method: "GET",
        url: `${goodsUrl}/${id}`,
        headers: { authorization: first.auth },
      });
      expect(read.json()).toMatchObject({ sellingPrice: 21 });
    });

    it("returns not-found for a missing good and for another venue's good", async () => {
      const manager = await makeMember(["Manager"]);
      const other = await createTestOwnerCompany();
      const otherBusiness = await createTestBusiness({
        companyId: other.company._id,
        tradeName: "Other Venue",
        currencyTrade: "USD",
        taxNumber: `TAX-${new Types.ObjectId()}`,
        address: validAddress,
      });
      const foreign = await createTestBusinessGood({
        businessId: otherBusiness._id,
        subcategoryId: starterId,
        name: "Foreign soup",
      });
      const app = await getTestApp();

      const missing = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${new Types.ObjectId()}`,
        headers: { authorization: manager.auth },
        payload: createPayload(),
      });
      expect(missing.statusCode).toBe(404);
      expect(isProblemDetails(missing)).toBe(true);

      const foreignResponse = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${foreign._id}`,
        headers: { authorization: manager.auth },
        payload: createPayload(),
      });
      expect(foreignResponse.statusCode).toBe(404);
      expect(isProblemDetails(foreignResponse)).toBe(true);
      expect((await BusinessGood.findById(foreign._id).lean())?.name).toBe(
        "Foreign soup",
      );
    });

    it("refuses an employee, a supervisor, a customer, and a caller with no access", async () => {
      const { id } = await createGood();

      const employee = await makeMember(["Waiter"]);
      const supervisor = await makeMember(["Supervisor"]);
      const customer = await makeUser();
      const app = await getTestApp();

      for (const actor of [employee, supervisor, customer]) {
        const response = await app.inject({
          method: "PATCH",
          url: `${goodsUrl}/${id}`,
          headers: { authorization: actor.auth },
          payload: createPayload({ name: "Hacked" }),
        });
        expect(response.statusCode, actor.email).toBe(403);
        expect(isProblemDetails(response)).toBe(true);
      }

      const anonymous = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${id}`,
        payload: createPayload({ name: "Hacked" }),
      });
      expect(anonymous.statusCode).toBe(401);
      expect((await BusinessGood.findById(id).lean())?.name).toBe(
        "Cheese Burger",
      );
    });

    it("lets an Owner edit a good without membership", async () => {
      const { id } = await createGood();
      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${id}`,
        headers: { authorization: ownerAuth },
        payload: createPayload({ sellingPrice: 18 }),
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ sellingPrice: 18 });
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

    it("auto-clears a stamped Manually unavailable good on a later work day read", async () => {
      await Business.findByIdAndUpdate(businessId, {
        timezone: "America/Los_Angeles",
      });
      const good = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Yesterday 86",
        availability: "Manually unavailable",
      });
      await BusinessGood.updateOne(
        { _id: good._id },
        { $set: { manualUnavailableWorkDay: "2026-03-09" } },
      );
      const app = await getTestApp();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-03-10T18:00:00.000Z"));

      try {
        const response = await app.inject({
          method: "GET",
          url: `${goodsUrl}/${good._id}`,
          headers: { authorization: ownerAuth },
        });

        expect(response.statusCode).toBe(200);
        expect(isJson(response)).toBe(true);
        expect(response.json()).toMatchObject({
          id: String(good._id),
          availability: "Available",
        });
        const stored = await BusinessGood.findById(good._id).lean();
        expect(stored?.availability).toBe("Available");
        expect(stored).not.toHaveProperty("manualUnavailableWorkDay");
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not auto-clear Manually unavailable when no work day is stored", async () => {
      await Business.findByIdAndUpdate(businessId, {
        timezone: "America/Los_Angeles",
      });
      const good = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Sticky legacy 86",
        availability: "Manually unavailable",
      });
      const app = await getTestApp();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-03-11T18:00:00.000Z"));

      try {
        const response = await app.inject({
          method: "GET",
          url: `${goodsUrl}/${good._id}`,
          headers: { authorization: ownerAuth },
        });

        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({
          availability: "Manually unavailable",
        });
        const stored = await BusinessGood.findById(good._id).lean();
        expect(stored?.availability).toBe("Manually unavailable");
        expect(stored).not.toHaveProperty("manualUnavailableWorkDay");
      } finally {
        vi.useRealTimers();
      }
    });

    it("keeps a same-day stamped Manually unavailable good unavailable on read", async () => {
      await Business.findByIdAndUpdate(businessId, {
        timezone: "America/Los_Angeles",
      });
      const good = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Same day 86",
        availability: "Manually unavailable",
      });
      await BusinessGood.updateOne(
        { _id: good._id },
        { $set: { manualUnavailableWorkDay: "2026-03-10" } },
      );
      const app = await getTestApp();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-03-10T20:00:00.000Z"));

      try {
        const response = await app.inject({
          method: "GET",
          url: `${goodsUrl}/${good._id}`,
          headers: { authorization: ownerAuth },
        });

        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({
          availability: "Manually unavailable",
          manualUnavailableWorkDay: "2026-03-10",
        });
        expect(
          (await BusinessGood.findById(good._id).lean())
            ?.manualUnavailableWorkDay,
        ).toBe("2026-03-10");
      } finally {
        vi.useRealTimers();
      }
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

  describe("images on create and edit", () => {
    type ImageView = { id: string; url: string };

    async function createGoodWithImages(
      imageCount: number,
      auth = ownerAuth,
    ): Promise<{ id: string; images: ImageView[]; auth: string }> {
      const form = appendGoodFields(new FormData());
      for (let i = 0; i < imageCount; i += 1) {
        appendImage(form, `dish-${i}.png`);
      }
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: goodsUrl,
        payload: form,
        headers: {
          ...testRequestHeaders("POST", auth),
          "content-type": "multipart/form-data",
        },
      });
      expect(response.statusCode, response.body).toBe(201);
      expect(isJson(response)).toBe(true);
      const body = response.json() as { id: string; images: ImageView[] };
      return { id: body.id, images: body.images, auth };
    }

    it("creates a good with up to three images through the upload rail", async () => {
      const { images } = await createGoodWithImages(2);

      expect(images).toHaveLength(2);
      expect(images[0]).toEqual(
        expect.objectContaining({
          id: expect.stringMatching(/^[a-f0-9]{24}$/i),
          url: expect.stringContaining("https://"),
        }),
      );
      expect(images[1]?.url).not.toBe(images[0]?.url);
      expect(uploadFilesCloudinaryMock).toHaveBeenCalledTimes(1);
      expect(await AuditEntry.countDocuments()).toBe(0);
      expect(await Notification.countDocuments()).toBe(0);
    });

    it("rejects a fourth image on create", async () => {
      const form = appendGoodFields(new FormData());
      for (let i = 0; i < 4; i += 1) appendImage(form, `dish-${i}.png`);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: goodsUrl,
        payload: form,
        headers: {
          ...testRequestHeaders("POST", ownerAuth),
          "content-type": "multipart/form-data",
        },
      });

      expect(response.statusCode).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
      expect(await BusinessGood.countDocuments()).toBe(0);
      expect(uploadFilesCloudinaryMock).not.toHaveBeenCalled();
    });

    it("keeps selected images, appends new files, and respects order", async () => {
      const { id, images, auth } = await createGoodWithImages(2);
      const keepSecond = images[1]!;
      const form = appendGoodFields(new FormData());
      form.append("imageIds", JSON.stringify([keepSecond.id]));
      appendImage(form, "replacement.png");

      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${id}`,
        payload: form,
        headers: {
          authorization: auth,
          "content-type": "multipart/form-data",
        },
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(isJson(response)).toBe(true);
      const body = response.json() as { images: ImageView[] };
      expect(body.images).toHaveLength(2);
      expect(body.images[0]).toEqual(keepSecond);
      expect(body.images[1]?.id).not.toBe(images[0]?.id);
      expect(body.images[1]?.url).toEqual(expect.stringContaining("https://"));
      expect(deleteFilesCloudinaryMock).toHaveBeenCalledWith(images[0]!.url);
    });

    it("clears images when imageIds is empty and no files are sent", async () => {
      const { id, images, auth } = await createGoodWithImages(1);
      const form = appendGoodFields(new FormData());
      form.append("imageIds", JSON.stringify([]));

      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${id}`,
        payload: form,
        headers: {
          authorization: auth,
          "content-type": "multipart/form-data",
        },
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(isJson(response)).toBe(true);
      expect(response.json()).toMatchObject({ images: [] });
      expect(deleteFilesCloudinaryMock).toHaveBeenCalledWith(images[0]!.url);
      const stored = await BusinessGood.findById(id).lean();
      expect(stored?.images ?? []).toEqual([]);
    });

    it("reorders kept images without uploading when only imageIds change", async () => {
      const { id, images, auth } = await createGoodWithImages(2);
      const form = appendGoodFields(new FormData());
      form.append(
        "imageIds",
        JSON.stringify([images[1]!.id, images[0]!.id]),
      );

      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${id}`,
        payload: form,
        headers: {
          authorization: auth,
          "content-type": "multipart/form-data",
        },
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(isJson(response)).toBe(true);
      expect(response.json()).toMatchObject({
        images: [images[1], images[0]],
      });
      expect(uploadFilesCloudinaryMock).toHaveBeenCalledTimes(1);
      expect(deleteFilesCloudinaryMock).not.toHaveBeenCalled();
    });

    it("rejects a replace that would exceed three images", async () => {
      const { id, images, auth } = await createGoodWithImages(3);
      const form = appendGoodFields(new FormData());
      form.append(
        "imageIds",
        JSON.stringify(images.map((image) => image.id)),
      );
      appendImage(form, "fourth.png");

      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${id}`,
        payload: form,
        headers: {
          authorization: auth,
          "content-type": "multipart/form-data",
        },
      });

      expect(response.statusCode).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
      const stored = await BusinessGood.findById(id).lean();
      expect(stored?.images).toHaveLength(3);
    });

    it("includes images on manager and staff catalogue reads", async () => {
      const { id, images } = await createGoodWithImages(1);
      const employee = await makeMember(["Waiter"]);
      const supervisor = await makeMember(["Supervisor"]);
      const app = await getTestApp();

      const managerRead = await app.inject({
        method: "GET",
        url: `${goodsUrl}/${id}`,
        headers: { authorization: ownerAuth },
      });
      expect(managerRead.statusCode).toBe(200);
      expect(isJson(managerRead)).toBe(true);
      expect(managerRead.json()).toMatchObject({ images });

      for (const actor of [employee, supervisor]) {
        const staffList = await app.inject({
          method: "GET",
          url: goodsUrl,
          headers: { authorization: actor.auth },
        });
        expect(staffList.statusCode).toBe(200);
        expect(isJson(staffList)).toBe(true);
        expect(staffList.json()).toEqual([
          expect.objectContaining({
            name: "Cheese Burger",
            images,
          }),
        ]);
        expect(staffList.json()[0]).not.toHaveProperty("keyword");
      }
    });

    it("leaves images unchanged on a price-only JSON edit", async () => {
      const { id, images, auth } = await createGoodWithImages(1);
      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${id}`,
        headers: { authorization: auth },
        payload: createPayload({ sellingPrice: 14.5 }),
      });

      expect(response.statusCode).toBe(200);
      expect(isJson(response)).toBe(true);
      expect(response.json()).toMatchObject({
        sellingPrice: 14.5,
        images,
      });
      expect(uploadFilesCloudinaryMock).toHaveBeenCalledTimes(1);
      expect(deleteFilesCloudinaryMock).not.toHaveBeenCalled();
    });

    it("refuses image changes from an employee", async () => {
      const { id, images } = await createGoodWithImages(1);
      const employee = await makeMember(["Waiter"]);
      const form = appendGoodFields(new FormData());
      form.append("imageIds", JSON.stringify([]));

      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${goodsUrl}/${id}`,
        payload: form,
        headers: {
          authorization: employee.auth,
          "content-type": "multipart/form-data",
        },
      });

      expect(response.statusCode).toBe(403);
      expect(isProblemDetails(response)).toBe(true);
      const stored = await BusinessGood.findById(id).lean();
      expect(stored?.images).toHaveLength(1);
      expect(String(stored?.images?.[0]?._id)).toBe(images[0]!.id);
    });
  });

  describe("POST mark-unavailable and clear-unavailable", () => {
    function markUrl(id: Types.ObjectId | string): string {
      return `${goodsUrl}/${id}/mark-unavailable`;
    }

    function clearUrl(id: Types.ObjectId | string): string {
      return `${goodsUrl}/${id}/clear-unavailable`;
    }

    it("marks an Available good Manually unavailable and stamps the venue work day", async () => {
      await Business.findByIdAndUpdate(businessId, {
        timezone: "America/Los_Angeles",
      });
      const manager = await makeMember(["Manager"]);
      const good = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "86 Burger",
        availability: "Available",
      });
      const app = await getTestApp();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-03-10T18:00:00.000Z"));

      try {
        const response = await app.inject({
          method: "POST",
          url: markUrl(good._id),
          headers: testRequestHeaders("POST", manager.auth),
        });

        expect(response.statusCode).toBe(200);
        expect(isJson(response)).toBe(true);
        expect(response.json()).toMatchObject({
          id: String(good._id),
          availability: "Manually unavailable",
          manualUnavailableWorkDay: "2026-03-10",
        });

        const stored = await BusinessGood.findById(good._id).lean();
        expect(stored?.availability).toBe("Manually unavailable");
        expect(stored?.manualUnavailableWorkDay).toBe("2026-03-10");
        expect(await AuditEntry.countDocuments()).toBe(0);
        expect(await Notification.countDocuments()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it("keeps the original work day when remaking an already Manually unavailable good", async () => {
      await Business.findByIdAndUpdate(businessId, {
        timezone: "America/Los_Angeles",
      });
      const manager = await makeMember(["Manager"]);
      const good = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Sticky 86",
        availability: "Manually unavailable",
      });
      await BusinessGood.updateOne(
        { _id: good._id },
        { $set: { manualUnavailableWorkDay: "2026-03-09" } },
      );
      const app = await getTestApp();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-03-10T18:00:00.000Z"));

      try {
        const response = await app.inject({
          method: "POST",
          url: markUrl(good._id),
          headers: testRequestHeaders("POST", manager.auth),
        });

        expect(response.statusCode).toBe(200);
        expect(isJson(response)).toBe(true);
        expect(response.json()).toMatchObject({
          availability: "Manually unavailable",
        });
        const stored = await BusinessGood.findById(good._id).lean();
        expect(stored?.manualUnavailableWorkDay).toBe("2026-03-09");
      } finally {
        vi.useRealTimers();
      }
    });

    it("clears Manually unavailable back to Available and leaves Available unchanged", async () => {
      const manager = await makeMember(["Manager"]);
      const marked = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Clear Me",
        availability: "Manually unavailable",
      });
      await BusinessGood.updateOne(
        { _id: marked._id },
        { $set: { manualUnavailableWorkDay: "2026-03-10" } },
      );
      const already = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Already Open",
        availability: "Available",
      });
      const app = await getTestApp();

      const cleared = await app.inject({
        method: "POST",
        url: clearUrl(marked._id),
        headers: testRequestHeaders("POST", manager.auth),
      });
      expect(cleared.statusCode).toBe(200);
      expect(isJson(cleared)).toBe(true);
      expect(cleared.json()).toMatchObject({
        id: String(marked._id),
        availability: "Available",
      });
      const storedMarked = await BusinessGood.findById(marked._id).lean();
      expect(storedMarked?.availability).toBe("Available");
      expect(storedMarked).not.toHaveProperty("manualUnavailableWorkDay");

      const noop = await app.inject({
        method: "POST",
        url: clearUrl(already._id),
        headers: testRequestHeaders("POST", manager.auth),
      });
      expect(noop.statusCode).toBe(200);
      expect(isJson(noop)).toBe(true);
      expect(noop.json()).toMatchObject({ availability: "Available" });
      expect(await AuditEntry.countDocuments()).toBe(0);
      expect(await Notification.countDocuments()).toBe(0);
    });

    it("refuses mark and clear when the good is Sold out", async () => {
      const manager = await makeMember(["Manager"]);
      const good = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Sold Out Soup",
        availability: "Sold out",
      });
      const app = await getTestApp();

      const mark = await app.inject({
        method: "POST",
        url: markUrl(good._id),
        headers: testRequestHeaders("POST", manager.auth),
      });
      expect(mark.statusCode).toBe(409);
      expect(isProblemDetails(mark)).toBe(true);

      const clear = await app.inject({
        method: "POST",
        url: clearUrl(good._id),
        headers: testRequestHeaders("POST", manager.auth),
      });
      expect(clear.statusCode).toBe(409);
      expect(isProblemDetails(clear)).toBe(true);

      const stored = await BusinessGood.findById(good._id).lean();
      expect(stored?.availability).toBe("Sold out");
    });

    it("allows Owner and admin, refuses employee and supervisor without the capability", async () => {
      const good = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Capability Burger",
        availability: "Available",
      });
      const admin = await makeMember(["Admin"]);
      const employee = await makeMember(["Waiter"]);
      const supervisor = await makeMember(["Supervisor"]);
      const app = await getTestApp();

      const ownerMark = await app.inject({
        method: "POST",
        url: markUrl(good._id),
        headers: testRequestHeaders("POST", ownerAuth),
      });
      expect(ownerMark.statusCode).toBe(200);
      expect(isJson(ownerMark)).toBe(true);
      expect(ownerMark.json()).toMatchObject({
        availability: "Manually unavailable",
      });

      await BusinessGood.updateOne(
        { _id: good._id },
        {
          $set: { availability: "Available", available: true },
          $unset: { manualUnavailableWorkDay: "" },
        },
      );

      const adminMark = await app.inject({
        method: "POST",
        url: markUrl(good._id),
        headers: testRequestHeaders("POST", admin.auth),
      });
      expect(adminMark.statusCode).toBe(200);
      expect(isJson(adminMark)).toBe(true);

      for (const actor of [employee, supervisor]) {
        const response = await app.inject({
          method: "POST",
          url: clearUrl(good._id),
          headers: testRequestHeaders("POST", actor.auth),
        });
        expect(response.statusCode, actor.email).toBe(403);
        expect(isProblemDetails(response)).toBe(true);
      }

      const anonymous = await app.inject({
        method: "POST",
        url: markUrl(good._id),
      });
      expect(anonymous.statusCode).toBe(401);
    });

    it("falls back to UTC when the venue timezone is missing or invalid", async () => {
      await Business.findByIdAndUpdate(businessId, {
        $unset: { timezone: "" },
      });
      const manager = await makeMember(["Manager"]);
      const missingTz = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "UTC Fallback",
        availability: "Available",
      });
      const app = await getTestApp();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-03-10T02:00:00.000Z"));

      try {
        const response = await app.inject({
          method: "POST",
          url: markUrl(missingTz._id),
          headers: testRequestHeaders("POST", manager.auth),
        });
        expect(response.statusCode).toBe(200);
        expect(isJson(response)).toBe(true);
        expect(
          (await BusinessGood.findById(missingTz._id).lean())
            ?.manualUnavailableWorkDay,
        ).toBe("2026-03-10");

        await Business.findByIdAndUpdate(businessId, {
          timezone: "Not/AZone",
        });
        const invalidTz = await createTestBusinessGood({
          businessId,
          subcategoryId: starterId,
          name: "Invalid Zone",
          availability: "Available",
        });
        const invalid = await app.inject({
          method: "POST",
          url: markUrl(invalidTz._id),
          headers: testRequestHeaders("POST", manager.auth),
        });
        expect(invalid.statusCode).toBe(200);
        expect(isJson(invalid)).toBe(true);
        expect(
          (await BusinessGood.findById(invalidTz._id).lean())
            ?.manualUnavailableWorkDay,
        ).toBe("2026-03-10");
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("DELETE /api/v1/business/:businessId/goods/:businessGoodId", () => {
    function deleteUrl(id: Types.ObjectId | string): string {
      return `${goodsUrl}/${id}`;
    }

    it("soft-deletes an unused good and hides it from the ordinary list", async () => {
      const manager = await makeMember(["Manager"]);
      const good = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Delete Me",
      });
      const app = await getTestApp();

      const response = await app.inject({
        method: "DELETE",
        url: deleteUrl(good._id),
        headers: testRequestHeaders("DELETE", manager.auth),
      });

      expect(response.statusCode).toBe(204);
      expect(response.body).toBe("");
      expect(await AuditEntry.countDocuments()).toBe(0);
      expect(await Notification.countDocuments()).toBe(0);

      const stored = await BusinessGood.findById(good._id)
        .setOptions({ includeDeleted: true })
        .lean();
      expect(stored?.deleted).toBe(true);
      expect(stored?.deletedAt).toBeInstanceOf(Date);
      expect(String(stored?.deletedBy)).toBe(manager.userId.toString());

      const activeList = await app.inject({
        method: "GET",
        url: goodsUrl,
        headers: { authorization: manager.auth },
      });
      expect(activeList.statusCode).toBe(200);
      expect(isJson(activeList)).toBe(true);
      expect(
        (activeList.json() as Array<{ name: string }>).map((row) => row.name),
      ).toEqual([]);

      const employee = await makeMember(["Waiter"]);
      const staffCatalogue = await app.inject({
        method: "GET",
        url: goodsUrl,
        headers: { authorization: employee.auth },
      });
      expect(staffCatalogue.statusCode).toBe(200);
      expect(isJson(staffCatalogue)).toBe(true);
      expect(staffCatalogue.json()).toEqual([]);

      const withDeleted = await app.inject({
        method: "GET",
        url: `${goodsUrl}?includeDeleted=true`,
        headers: { authorization: manager.auth },
      });
      expect(withDeleted.statusCode).toBe(200);
      expect(isJson(withDeleted)).toBe(true);
      expect(
        (withDeleted.json() as Array<{ name: string }>).map((row) => row.name),
      ).toEqual(["Delete Me"]);
    });

    it("frees the name for a new active good after soft-delete", async () => {
      const manager = await makeMember(["Manager"]);
      const good = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Reusable Name",
      });
      const app = await getTestApp();

      const deleted = await app.inject({
        method: "DELETE",
        url: deleteUrl(good._id),
        headers: testRequestHeaders("DELETE", manager.auth),
      });
      expect(deleted.statusCode).toBe(204);

      const created = await app.inject({
        method: "POST",
        url: goodsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: createPayload({ name: "Reusable Name" }),
      });
      expect(created.statusCode).toBe(201);
      expect(isJson(created)).toBe(true);
      expect((created.json() as { id: string }).id).not.toBe(String(good._id));
    });

    it("allows Owner and admin, refuses employee, supervisor, outsider, and anonymous", async () => {
      const goods = await Promise.all(
        ["Owner Target", "Admin Target", "Staff Target", "Outsider Target"].map(
          (name) =>
            createTestBusinessGood({
              businessId,
              subcategoryId: starterId,
              name,
            }),
        ),
      );
      const admin = await makeMember(["Admin"]);
      const employee = await makeMember(["Waiter"]);
      const supervisor = await makeMember(["Supervisor"]);
      const outsider = await makeUser();
      const app = await getTestApp();

      const ownerDelete = await app.inject({
        method: "DELETE",
        url: deleteUrl(goods[0]!._id),
        headers: testRequestHeaders("DELETE", ownerAuth),
      });
      expect(ownerDelete.statusCode).toBe(204);

      const adminDelete = await app.inject({
        method: "DELETE",
        url: deleteUrl(goods[1]!._id),
        headers: testRequestHeaders("DELETE", admin.auth),
      });
      expect(adminDelete.statusCode).toBe(204);

      for (const actor of [employee, supervisor, outsider]) {
        const response = await app.inject({
          method: "DELETE",
          url: deleteUrl(goods[2]!._id),
          headers: testRequestHeaders("DELETE", actor.auth),
        });
        expect(response.statusCode, actor.email).toBe(403);
        expect(isProblemDetails(response)).toBe(true);
      }

      const anonymous = await app.inject({
        method: "DELETE",
        url: deleteUrl(goods[3]!._id),
      });
      expect(anonymous.statusCode).toBe(401);
      expect(isProblemDetails(anonymous)).toBe(true);
    });

    it("returns not-found for a missing good or another venue's good", async () => {
      const manager = await makeMember(["Manager"]);
      const otherOwner = await createTestOwnerCompany();
      const otherBusiness = await createTestBusiness({
        companyId: otherOwner.company._id,
        tradeName: "Other Venue",
        legalName: "Other Venue LLC",
        email: "other@venue.com",
        phoneNumber: "5550001111",
        taxNumber: `TAX-${new Types.ObjectId()}`,
        currencyTrade: "USD",
        address: validAddress,
      });
      const foreign = await createTestBusinessGood({
        businessId: otherBusiness._id,
        subcategoryId: starterId,
        name: "Foreign Burger",
      });
      const app = await getTestApp();

      for (const id of [new Types.ObjectId().toString(), String(foreign._id)]) {
        const response = await app.inject({
          method: "DELETE",
          url: deleteUrl(id),
          headers: testRequestHeaders("DELETE", manager.auth),
        });
        expect(response.statusCode).toBe(404);
        expect(isProblemDetails(response)).toBe(true);
      }
    });

    it("refuses delete while an open order uses the good as main or add-on", async () => {
      const manager = await makeMember(["Manager"]);
      const main = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Open Main",
      });
      const addOn = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Open Add-on",
        addOn: true,
      });
      const salesInstanceId = new Types.ObjectId();
      await Order.create({
        businessId,
        businessGoodId: main._id,
        salesInstanceId,
        dailyReferenceNumber: 1,
        billingStatus: "Open",
        orderGrossPrice: 10,
        orderNetPrice: 10,
        orderCostPrice: 3,
        orderStatus: "Sent",
      });
      await Order.create({
        businessId,
        businessGoodId: main._id,
        addOns: [addOn._id],
        salesInstanceId,
        dailyReferenceNumber: 2,
        billingStatus: "Open",
        orderGrossPrice: 12,
        orderNetPrice: 12,
        orderCostPrice: 4,
        orderStatus: "Sent",
      });
      const app = await getTestApp();

      for (const good of [main, addOn]) {
        const response = await app.inject({
          method: "DELETE",
          url: deleteUrl(good._id),
          headers: testRequestHeaders("DELETE", manager.auth),
        });
        expect(response.statusCode).toBe(409);
        expect(isProblemDetails(response)).toBe(true);
        expect(response.json()).toMatchObject({
          errors: [{ path: "openOrder", message: "Open order" }],
        });
      }

      const stillActive = await BusinessGood.find({
        _id: { $in: [main._id, addOn._id] },
      }).lean();
      expect(stillActive).toHaveLength(2);
    });

    it("allows delete when only paid or soft-deleted orders reference the good", async () => {
      const manager = await makeMember(["Manager"]);
      const good = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Closed Order Good",
      });
      const salesInstanceId = new Types.ObjectId();
      await Order.create({
        businessId,
        businessGoodId: good._id,
        salesInstanceId,
        dailyReferenceNumber: 1,
        billingStatus: "Paid",
        orderGrossPrice: 10,
        orderNetPrice: 10,
        orderCostPrice: 3,
        orderStatus: "Sent",
      });
      await Order.create({
        businessId,
        businessGoodId: good._id,
        salesInstanceId,
        dailyReferenceNumber: 2,
        billingStatus: "Open",
        orderGrossPrice: 10,
        orderNetPrice: 10,
        orderCostPrice: 3,
        orderStatus: "Sent",
        deleted: true,
        deletedAt: new Date(),
      });
      const app = await getTestApp();

      const response = await app.inject({
        method: "DELETE",
        url: deleteUrl(good._id),
        headers: testRequestHeaders("DELETE", manager.auth),
      });
      expect(response.statusCode).toBe(204);
    });

    it("refuses delete while another active good lists it as a set-menu member", async () => {
      const manager = await makeMember(["Manager"]);
      const member = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Combo Member",
      });
      await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Lunch Combo",
        mainCategory: "Set Menu",
      });
      await BusinessGood.updateOne(
        { businessId, name: "Lunch Combo" },
        { $set: { setMenuIds: [member._id] } },
      );
      const app = await getTestApp();

      const response = await app.inject({
        method: "DELETE",
        url: deleteUrl(member._id),
        headers: testRequestHeaders("DELETE", manager.auth),
      });

      expect(response.statusCode).toBe(409);
      expect(isProblemDetails(response)).toBe(true);
      expect(response.json()).toMatchObject({
        errors: [{ path: "setMenu", message: "Lunch Combo" }],
      });
    });

    it("does not let a promotion or the add-on flag block deletion", async () => {
      const manager = await makeMember(["Manager"]);
      const addOn = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Extra Cheese",
        addOn: true,
      });
      await Promotion.create({
        promotionName: "Starter Deal",
        businessId,
        promotionPeriod: {
          start: new Date("2024-01-01"),
          end: new Date("2026-12-31"),
        },
        weekDays: [
          "Monday",
          "Tuesday",
          "Wednesday",
          "Thursday",
          "Friday",
          "Saturday",
          "Sunday",
        ],
        activePromotion: true,
        promotionType: { fixedPrice: 9.99 },
      });
      const app = await getTestApp();

      const response = await app.inject({
        method: "DELETE",
        url: deleteUrl(addOn._id),
        headers: testRequestHeaders("DELETE", manager.auth),
      });
      expect(response.statusCode).toBe(204);

      const list = await app.inject({
        method: "GET",
        url: `${goodsUrl}?addOn=true`,
        headers: { authorization: manager.auth },
      });
      expect(list.statusCode).toBe(200);
      expect(list.json()).toEqual([]);
    });
  });

  describe("POST /api/v1/business/:businessId/goods/:businessGoodId/reactivate", () => {
    function reactivateUrl(id: Types.ObjectId | string): string {
      return `${goodsUrl}/${id}/reactivate`;
    }

    async function softDeleteGood(
      id: Types.ObjectId | string,
      auth: string,
    ): Promise<void> {
      const app = await getTestApp();
      const response = await app.inject({
        method: "DELETE",
        url: `${goodsUrl}/${id}`,
        headers: testRequestHeaders("DELETE", auth),
      });
      expect(response.statusCode).toBe(204);
    }

    it("reactivates the same soft-deleted record", async () => {
      const manager = await makeMember(["Manager"]);
      const good = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Bring Back",
        description: "Still here",
      });
      await softDeleteGood(good._id, manager.auth);
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: reactivateUrl(good._id),
        headers: testRequestHeaders("POST", manager.auth),
      });

      expect(response.statusCode).toBe(200);
      expect(isJson(response)).toBe(true);
      expect(response.json()).toMatchObject({
        id: String(good._id),
        name: "Bring Back",
        description: "Still here",
      });
      expect(await AuditEntry.countDocuments()).toBe(0);
      expect(await Notification.countDocuments()).toBe(0);

      const stored = await BusinessGood.findById(good._id).lean();
      expect(stored?.deleted).toBe(false);
      expect(stored?.deletedAt).toBeUndefined();
      expect(stored?.deletedBy).toBeUndefined();

      const list = await app.inject({
        method: "GET",
        url: goodsUrl,
        headers: { authorization: manager.auth },
      });
      expect(
        (list.json() as Array<{ name: string }>).map((row) => row.name),
      ).toEqual(["Bring Back"]);
    });

    it("refuses reactivation while another active good holds the name", async () => {
      const manager = await makeMember(["Manager"]);
      const original = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Shared Name",
      });
      await softDeleteGood(original._id, manager.auth);
      await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Shared Name",
      });
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: reactivateUrl(original._id),
        headers: testRequestHeaders("POST", manager.auth),
      });

      expect(response.statusCode).toBe(409);
      expect(isProblemDetails(response)).toBe(true);
      expect(response.json()).toMatchObject({
        detail:
          "A business good with this name already exists at this venue.",
      });

      const stored = await BusinessGood.findById(original._id)
        .setOptions({ includeDeleted: true })
        .lean();
      expect(stored?.deleted).toBe(true);
    });

    it("rejects unknown fields on the reactivate body", async () => {
      const manager = await makeMember(["Manager"]);
      const good = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Strict Body",
        deleted: true,
      });
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: reactivateUrl(good._id),
        headers: testRequestHeaders("POST", manager.auth),
        payload: { name: "Nope" },
      });

      expect(response.statusCode).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("allows Owner and admin, refuses employee, supervisor, outsider, and anonymous", async () => {
      const good = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Reactivate Auth",
        deleted: true,
      });
      const admin = await makeMember(["Admin"]);
      const employee = await makeMember(["Waiter"]);
      const supervisor = await makeMember(["Supervisor"]);
      const outsider = await makeUser();
      const app = await getTestApp();

      const ownerOk = await app.inject({
        method: "POST",
        url: reactivateUrl(good._id),
        headers: testRequestHeaders("POST", ownerAuth),
      });
      expect(ownerOk.statusCode).toBe(200);
      expect(isJson(ownerOk)).toBe(true);

      await BusinessGood.updateOne(
        { _id: good._id },
        {
          $set: { deleted: true, deletedAt: new Date() },
        },
      ).setOptions({ includeDeleted: true });

      const adminOk = await app.inject({
        method: "POST",
        url: reactivateUrl(good._id),
        headers: testRequestHeaders("POST", admin.auth),
      });
      expect(adminOk.statusCode).toBe(200);

      await BusinessGood.updateOne(
        { _id: good._id },
        {
          $set: { deleted: true, deletedAt: new Date() },
        },
      ).setOptions({ includeDeleted: true });

      for (const actor of [employee, supervisor, outsider]) {
        const response = await app.inject({
          method: "POST",
          url: reactivateUrl(good._id),
          headers: testRequestHeaders("POST", actor.auth),
        });
        expect(response.statusCode, actor.email).toBe(403);
        expect(isProblemDetails(response)).toBe(true);
      }

      const anonymous = await app.inject({
        method: "POST",
        url: reactivateUrl(good._id),
      });
      expect(anonymous.statusCode).toBe(401);
      expect(isProblemDetails(anonymous)).toBe(true);
    });

    it("returns not-found for an active good, a missing id, or another venue", async () => {
      const manager = await makeMember(["Manager"]);
      const active = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Still Active",
      });
      const otherOwner = await createTestOwnerCompany();
      const otherBusiness = await createTestBusiness({
        companyId: otherOwner.company._id,
        tradeName: "Other Venue",
        legalName: "Other Venue LLC",
        email: "other2@venue.com",
        phoneNumber: "5550002222",
        taxNumber: `TAX-${new Types.ObjectId()}`,
        currencyTrade: "USD",
        address: validAddress,
      });
      const foreign = await createTestBusinessGood({
        businessId: otherBusiness._id,
        subcategoryId: starterId,
        name: "Foreign Deleted",
        deleted: true,
      });
      const app = await getTestApp();

      for (const id of [
        String(active._id),
        new Types.ObjectId().toString(),
        String(foreign._id),
      ]) {
        const response = await app.inject({
          method: "POST",
          url: reactivateUrl(id),
          headers: testRequestHeaders("POST", manager.auth),
        });
        expect(response.statusCode).toBe(404);
        expect(isProblemDetails(response)).toBe(true);
      }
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

  describe("attempt idempotency", () => {
    it("requires a key on create, replays the first good, and keeps a new-key name collision a conflict", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const payload = createPayload();

      const { first } = await expectIdempotentReplay({
        inject: (options) => app.inject(options),
        request: {
          method: "POST",
          url: goodsUrl,
          authorization: manager.auth,
          payload,
        },
        key: "goods-create-retry",
        expectedStatus: 201,
        differentPayload: createPayload({ name: "Other Burger" }),
        readState: () =>
          BusinessGood.countDocuments({
            businessId,
            name: "Cheese Burger",
          }),
      });
      expect(first.json()).toMatchObject({ name: "Cheese Burger" });

      const collision = await app.inject({
        method: "POST",
        url: goodsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload,
      });
      expect(collision.statusCode).toBe(409);
      expect(isProblemDetails(collision)).toBe(true);
      await expect(
        BusinessGood.countDocuments({ businessId, name: "Cheese Burger" }),
      ).resolves.toBe(1);
    });

    it("replays delete and reactivate retries", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const good = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Replay Good",
      });
      const deletedState = async (): Promise<boolean> => {
        const doc = await BusinessGood.findById(good._id)
          .setOptions({ includeDeleted: true })
          .select("deleted")
          .lean();
        return doc?.deleted === true;
      };

      await expectIdempotentReplay({
        inject: (options) => app.inject(options),
        request: {
          method: "DELETE",
          url: `${goodsUrl}/${good._id}`,
          authorization: manager.auth,
        },
        key: "goods-delete-retry",
        expectedStatus: 204,
        readState: deletedState,
      });

      await expectIdempotentReplay({
        inject: (options) => app.inject(options),
        request: {
          method: "POST",
          url: `${goodsUrl}/${good._id}/reactivate`,
          authorization: manager.auth,
        },
        key: "goods-reactivate-retry",
        expectedStatus: 200,
        readState: deletedState,
      });
    });

    it("keeps field edits and 86 toggles natural repeats without a key", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const good = await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Natural Good",
      });
      const edit = createPayload({ name: "Natural Good" });

      for (let i = 0; i < 2; i += 1) {
        const response = await app.inject({
          method: "PATCH",
          url: `${goodsUrl}/${good._id}`,
          headers: { authorization: manager.auth },
          payload: edit,
        });
        expect(response.statusCode).toBe(200);
        expect(isJson(response)).toBe(true);
      }

      for (const action of [
        "mark-unavailable",
        "mark-unavailable",
        "clear-unavailable",
        "clear-unavailable",
      ]) {
        const response = await app.inject({
          method: "POST",
          url: `${goodsUrl}/${good._id}/${action}`,
          headers: { authorization: manager.auth },
        });
        expect(response.statusCode).toBe(200);
      }

      const keyedToggle = await app.inject({
        method: "POST",
        url: `${goodsUrl}/${good._id}/mark-unavailable`,
        headers: {
          authorization: manager.auth,
          "Idempotency-Key": "goods-natural-key",
        },
      });
      expect(keyedToggle.statusCode).toBe(200);
      expect(keyedToggle.headers["idempotency-key"]).toBe(
        "goods-natural-key",
      );
    });
  });
});
