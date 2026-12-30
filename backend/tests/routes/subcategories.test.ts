/**
 * Subcategory tree HTTP seam — seed, authoring, access, and isolation.
 *
 * Failures are RFC 9457 `application/problem+json`. Successes assert status,
 * content type, and body. The first read seeds the default tree; writes are
 * manager-or-above and never audit or push live events.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { Types } from "mongoose";
import type { SellableMainCategory } from "restaurant-pos-packages/enums";
import type {
  SubcategoryTree,
  SubcategoryTreeNode,
} from "restaurant-pos-packages/interfaces/ISubcategory";

import { generateTestToken, getTestApp } from "../setup.ts";
import {
  expectIdempotentReplay,
  expectLostReplyReplay,
  testRequestHeaders,
} from "../helpers/idempotency.ts";
import AuditEntry from "../../src/models/auditEntry.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import Employee from "../../src/models/employee.ts";
import Notification from "../../src/models/notification.ts";
import Subcategory from "../../src/models/subcategory.ts";
import User from "../../src/models/user.ts";
import {
  createTestBusiness,
  createTestOwnerCompany,
} from "../helpers/fixtures.ts";
import {
  detail,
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

function flatten(nodes: SubcategoryTreeNode[]): SubcategoryTreeNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}

function categoryOf(
  tree: SubcategoryTree,
  mainCategory: SellableMainCategory,
): SubcategoryTreeNode[] {
  return tree.categories.find((entry) => entry.mainCategory === mainCategory)
    ?.nodes ?? [];
}

function labelsOf(nodes: SubcategoryTreeNode[]): string[] {
  return nodes.map((node) => node.label);
}

describe("Subcategory tree routes", () => {
  let businessId: Types.ObjectId;
  let ownerUserId: Types.ObjectId;
  let ownerAuth: string;
  let treeUrl: string;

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

  async function readTree(auth: string): Promise<{
    statusCode: number;
    body: SubcategoryTree;
    response: Awaited<ReturnType<Awaited<ReturnType<typeof getTestApp>>["inject"]>>;
  }> {
    const app = await getTestApp();
    const response = await app.inject({
      method: "GET",
      url: treeUrl,
      headers: { authorization: auth },
    });
    return {
      statusCode: response.statusCode,
      body: response.json() as SubcategoryTree,
      response,
    };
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
    treeUrl = `/api/v1/business/${businessId}/subcategories`;
  });

  describe("GET /api/v1/business/:businessId/subcategories", () => {
    it("refuses an unauthenticated read", async () => {
      const app = await getTestApp();
      const response = await app.inject({ method: "GET", url: treeUrl });

      expect(response.statusCode).toBe(401);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("refuses a caller with no membership or ownership", async () => {
      const outsider = await makeUser();
      const app = await getTestApp();
      const response = await app.inject({
        method: "GET",
        url: treeUrl,
        headers: { authorization: outsider.auth },
      });

      expect(response.statusCode).toBe(403);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("refuses a customer with no membership at the venue", async () => {
      const customer = await makeUser("Guest", "Diner");
      const app = await getTestApp();
      const response = await app.inject({
        method: "GET",
        url: treeUrl,
        headers: { authorization: customer.auth },
      });

      expect(response.statusCode).toBe(403);
      expect(isProblemDetails(response)).toBe(true);
    });

    it.each(["employee", "supervisor"] as const)(
      "lets a %s read the seeded tree",
      async (layer) => {
        const role = layer === "employee" ? "Waiter" : "Supervisor";
        const member = await makeMember([role]);
        const tree = await readTree(member.auth);

        expect(tree.statusCode).toBe(200);
        expect(isJson(tree.response)).toBe(true);
        expect(labelsOf(categoryOf(tree.body, "Food"))).toEqual([
          "Dessert",
          "Main",
          "Other",
          "Side",
          "Starter",
        ]);
      },
    );

    it("seeds the default tree on the first read and keeps it on a repeated read", async () => {
      const first = await readTree(ownerAuth);
      expect(first.statusCode).toBe(200);
      expect(isJson(first.response)).toBe(true);
      expect(first.body.categories.map((entry) => entry.mainCategory)).toEqual([
        "Food",
        "Beverage",
        "Set Menu",
        "Merchandise",
        "Other",
      ]);
      expect(labelsOf(categoryOf(first.body, "Food"))).toEqual([
        "Dessert",
        "Main",
        "Other",
        "Side",
        "Starter",
      ]);
      expect(labelsOf(categoryOf(first.body, "Beverage"))).toEqual([
        "Beer",
        "Hot drink",
        "Other",
        "Soft drink",
        "Spirit",
        "Wine",
      ]);
      expect(labelsOf(categoryOf(first.body, "Set Menu"))).toEqual([
        "Other",
        "Set menu",
      ]);
      expect(labelsOf(categoryOf(first.body, "Merchandise"))).toEqual([
        "Merchandise",
        "Other",
      ]);
      expect(labelsOf(categoryOf(first.body, "Other"))).toEqual(["Other"]);
      expect(flatten(categoryOf(first.body, "Food")).every((node) => node.seeded)).toBe(
        true,
      );

      const second = await readTree(ownerAuth);
      expect(second.statusCode).toBe(200);
      expect(second.body).toEqual(first.body);
    });

    it("does not show another venue's nodes", async () => {
      const other = await createTestOwnerCompany();
      const otherBusiness = await createTestBusiness({
        companyId: other.company._id,
        tradeName: "Other Venue",
        legalName: "Other Venue LLC",
        email: "other@restaurant.com",
        phoneNumber: "1234567890",
        taxNumber: `TAX-${new Types.ObjectId()}`,
        currencyTrade: "USD",
        address: validAddress,
      });
      const otherAuth = await generateTestToken({
        id: other.user._id.toString(),
        email: `owner-${other.user._id}@test.com`,
        type: "user",
        role: "Customer",
      });
      const app = await getTestApp();
      await app.inject({
        method: "POST",
        url: `/api/v1/business/${otherBusiness._id}/subcategories`,
        headers: testRequestHeaders("POST", otherAuth),
        payload: { label: "Secret tacos", mainCategory: "Food" },
      });

      const tree = await readTree(ownerAuth);
      const food = flatten(categoryOf(tree.body, "Food"));
      expect(food.map((node) => node.label)).not.toContain("Secret tacos");
    });
  });

  describe("POST /api/v1/business/:businessId/subcategories", () => {
    it("lets an admin add a node under a main category", async () => {
      const admin = await makeMember(["Admin"]);
      await readTree(admin.auth);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", admin.auth),
        payload: { label: "Tacos", mainCategory: "Food" },
      });

      expect(response.statusCode).toBe(201);
      expect(isJson(response)).toBe(true);
      expect(response.json()).toMatchObject({
        label: "Tacos",
        mainCategory: "Food",
        seeded: false,
      });
    });

    it("lets an Owner add a node without an employee membership", async () => {
      await readTree(ownerAuth);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", ownerAuth),
        payload: { label: "Owner tacos", mainCategory: "Food" },
      });

      expect(response.statusCode).toBe(201);
      expect(isJson(response)).toBe(true);
      expect(response.json()).toMatchObject({
        label: "Owner tacos",
        seeded: false,
      });
    });

    it("lets a manager add a node under a main category", async () => {
      const manager = await makeMember(["Manager"]);
      await readTree(manager.auth);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { label: "Tacos", mainCategory: "Food" },
      });

      expect(response.statusCode).toBe(201);
      expect(isJson(response)).toBe(true);
      expect(response.json()).toMatchObject({
        label: "Tacos",
        mainCategory: "Food",
        parentId: null,
        seeded: false,
      });

      const tree = await readTree(manager.auth);
      expect(labelsOf(categoryOf(tree.body, "Food"))).toEqual([
        "Dessert",
        "Main",
        "Other",
        "Side",
        "Starter",
        "Tacos",
      ]);
    });

    it("lets a manager add a node under an existing node", async () => {
      const manager = await makeMember(["Manager"]);
      const seeded = await readTree(manager.auth);
      const starter = flatten(categoryOf(seeded.body, "Food")).find(
        (node) => node.label === "Starter",
      );
      expect(starter).toBeDefined();
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: {
          label: "Soup",
          mainCategory: "Food",
          parentId: starter!.id,
        },
      });

      expect(response.statusCode).toBe(201);
      const tree = await readTree(manager.auth);
      const parent = flatten(categoryOf(tree.body, "Food")).find(
        (node) => node.id === starter!.id,
      );
      expect(labelsOf(parent?.children ?? [])).toEqual(["Soup"]);
    });

    it("replays a parent-category mismatch decline unchanged", async () => {
      const manager = await makeMember(["Manager"]);
      const seeded = await readTree(manager.auth);
      const starter = flatten(categoryOf(seeded.body, "Food")).find(
        (node) => node.label === "Starter",
      );
      expect(starter).toBeDefined();
      const app = await getTestApp();
      const key = "subcategory-parent-mismatch-once";
      const headers = testRequestHeaders("POST", manager.auth, key);
      const payload = {
        label: "Wrong category",
        mainCategory: "Beverage",
        parentId: starter!.id,
      };

      const declined = await app.inject({
        method: "POST",
        url: treeUrl,
        headers,
        payload,
      });
      expect(declined.statusCode).toBe(403);
      expect(isProblemDetails(declined)).toBe(true);

      const retry = await app.inject({
        method: "POST",
        url: treeUrl,
        headers,
        payload,
      });
      expect(retry.statusCode).toBe(403);
      expect(retry.json()).toEqual(declined.json());
      const tree = await readTree(manager.auth);
      expect(labelsOf(categoryOf(tree.body, "Beverage"))).not.toContain(
        "Wrong category",
      );

      const newAttempt = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth, "subcategory-fixed"),
        payload: { ...payload, mainCategory: "Food" },
      });
      expect(newAttempt.statusCode, newAttempt.body).toBe(201);
    });

    it("allows the same label under a different parent", async () => {
      const manager = await makeMember(["Manager"]);
      const seeded = await readTree(manager.auth);
      const food = flatten(categoryOf(seeded.body, "Food"));
      const starter = food.find((node) => node.label === "Starter")!;
      const main = food.find((node) => node.label === "Main")!;
      const app = await getTestApp();

      const first = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { label: "Soup", mainCategory: "Food", parentId: starter.id },
      });
      const second = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { label: "Soup", mainCategory: "Food", parentId: main.id },
      });

      expect(first.statusCode).toBe(201);
      expect(second.statusCode).toBe(201);
    });

    it("refuses a duplicate label among active siblings", async () => {
      const manager = await makeMember(["Manager"]);
      await readTree(manager.auth);
      const app = await getTestApp();
      await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { label: "Tacos", mainCategory: "Food" },
      });
      const response = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { label: "Tacos", mainCategory: "Food" },
      });

      expect(response.statusCode).toBe(409);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("refuses a label that collides with a seeded sibling", async () => {
      const manager = await makeMember(["Manager"]);
      await readTree(manager.auth);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { label: "Starter", mainCategory: "Food" },
      });

      expect(response.statusCode).toBe(409);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("seeds the default tree on a write when the tree has not been read", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { label: "Tacos", mainCategory: "Food" },
      });

      expect(response.statusCode).toBe(201);
      expect(isJson(response)).toBe(true);
      const tree = await readTree(manager.auth);
      expect(labelsOf(categoryOf(tree.body, "Food"))).toEqual([
        "Dessert",
        "Main",
        "Other",
        "Side",
        "Starter",
        "Tacos",
      ]);
    });

    it("keeps a platform seed label seeded when create collides without a prior read", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { label: "Starter", mainCategory: "Food" },
      });

      expect(response.statusCode).toBe(409);
      expect(isProblemDetails(response)).toBe(true);
      const tree = await readTree(manager.auth);
      const starter = flatten(categoryOf(tree.body, "Food")).find(
        (node) => node.label === "Starter",
      );
      expect(starter?.seeded).toBe(true);
    });

    it("writes no audit entry and no in-app notification", async () => {
      const manager = await makeMember(["Manager"]);
      await readTree(manager.auth);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { label: "Tacos", mainCategory: "Food" },
      });

      expect(response.statusCode).toBe(201);
      expect(await AuditEntry.countDocuments()).toBe(0);
      expect(await Notification.countDocuments()).toBe(0);
    });

    it("refuses an unknown field with problem details", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: {
          label: "Tacos",
          mainCategory: "Food",
          extra: true,
        },
      });

      expect(response.statusCode).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
      expect(errorPaths(response).length).toBeGreaterThan(0);
    });

    it("rejects a client paymentId on the create body", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: {
          label: "Tacos",
          mainCategory: "Food",
          paymentId: "pay-1",
        },
      });

      expect(response.statusCode).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
    });

    it.each(["employee", "supervisor"] as const)(
      "refuses a %s write",
      async (layer) => {
        const role = layer === "employee" ? "Waiter" : "Supervisor";
        const member = await makeMember([role]);
        const app = await getTestApp();
        const response = await app.inject({
          method: "POST",
          url: treeUrl,
          headers: testRequestHeaders("POST", member.auth),
          payload: { label: "Tacos", mainCategory: "Food" },
        });

        expect(response.statusCode).toBe(403);
        expect(isProblemDetails(response)).toBe(true);
      },
    );
  });

  describe("PATCH /api/v1/business/:businessId/subcategories/:subcategoryId", () => {
    it("lets a manager rename a node they added", async () => {
      const manager = await makeMember(["Manager"]);
      await readTree(manager.auth);
      const app = await getTestApp();
      const created = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { label: "Tacos", mainCategory: "Food" },
      });
      const id = (created.json() as { id: string }).id;
      const response = await app.inject({
        method: "PATCH",
        url: `${treeUrl}/${id}`,
        headers: { authorization: manager.auth },
        payload: { label: "Tacos al pastor" },
      });

      expect(response.statusCode).toBe(200);
      expect(isJson(response)).toBe(true);
      expect(response.json()).toMatchObject({
        id,
        label: "Tacos al pastor",
        seeded: false,
      });
    });

    it("keeps a seeded node's platform label", async () => {
      const manager = await makeMember(["Manager"]);
      const seeded = await readTree(manager.auth);
      const starter = flatten(categoryOf(seeded.body, "Food")).find(
        (node) => node.label === "Starter",
      )!;
      const app = await getTestApp();
      const response = await app.inject({
        method: "PATCH",
        url: `${treeUrl}/${starter.id}`,
        headers: { authorization: manager.auth },
        payload: { label: "Starters" },
      });

      expect(response.statusCode).toBe(409);
      expect(isProblemDetails(response)).toBe(true);
      const again = await readTree(manager.auth);
      expect(
        flatten(categoryOf(again.body, "Food")).some(
          (node) => node.id === starter.id && node.label === "Starter",
        ),
      ).toBe(true);
    });

    it("rejects a client paymentId on the rename body", async () => {
      const manager = await makeMember(["Manager"]);
      await readTree(manager.auth);
      const app = await getTestApp();
      const created = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { label: "Tacos", mainCategory: "Food" },
      });
      const id = (created.json() as { id: string }).id;
      const response = await app.inject({
        method: "PATCH",
        url: `${treeUrl}/${id}`,
        headers: { authorization: manager.auth },
        payload: { label: "Tacos al pastor", paymentId: "pay-1" },
      });

      expect(response.statusCode).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("does not rename a node from another venue", async () => {
      const other = await createTestOwnerCompany();
      const otherBusiness = await createTestBusiness({
        companyId: other.company._id,
        tradeName: "Other Venue",
        legalName: "Other Venue LLC",
        email: "other@restaurant.com",
        phoneNumber: "1234567890",
        taxNumber: `TAX-${new Types.ObjectId()}`,
        currencyTrade: "USD",
        address: validAddress,
      });
      const otherAuth = await generateTestToken({
        id: other.user._id.toString(),
        email: `owner-${other.user._id}@test.com`,
        type: "user",
        role: "Customer",
      });
      const app = await getTestApp();
      await app.inject({
        method: "GET",
        url: `/api/v1/business/${otherBusiness._id}/subcategories`,
        headers: { authorization: otherAuth },
      });
      const created = await app.inject({
        method: "POST",
        url: `/api/v1/business/${otherBusiness._id}/subcategories`,
        headers: testRequestHeaders("POST", otherAuth),
        payload: { label: "Secret tacos", mainCategory: "Food" },
      });
      const foreignId = (created.json() as { id: string }).id;
      const manager = await makeMember(["Manager"]);
      const response = await app.inject({
        method: "PATCH",
        url: `${treeUrl}/${foreignId}`,
        headers: { authorization: manager.auth },
        payload: { label: "Hijacked" },
      });

      expect(response.statusCode).toBe(404);
      expect(isProblemDetails(response)).toBe(true);
    });
  });

  describe("DELETE /api/v1/business/:businessId/subcategories/:subcategoryId", () => {
    it("lets a manager soft-delete an unused custom node", async () => {
      const manager = await makeMember(["Manager"]);
      await readTree(manager.auth);
      const app = await getTestApp();
      const created = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { label: "Tacos", mainCategory: "Food" },
      });
      const id = (created.json() as { id: string }).id;
      const response = await app.inject({
        method: "DELETE",
        url: `${treeUrl}/${id}`,
        headers: testRequestHeaders("DELETE", manager.auth),
      });

      expect(response.statusCode).toBe(200);
      expect(isJson(response)).toBe(true);
      const tree = await readTree(manager.auth);
      expect(flatten(categoryOf(tree.body, "Food")).map((node) => node.id)).not.toContain(
        id,
      );
    });

    it("keeps a seeded node even when nothing uses it", async () => {
      const manager = await makeMember(["Manager"]);
      const seeded = await readTree(manager.auth);
      const starter = flatten(categoryOf(seeded.body, "Food")).find(
        (node) => node.label === "Starter",
      )!;
      const app = await getTestApp();
      const response = await app.inject({
        method: "DELETE",
        url: `${treeUrl}/${starter.id}`,
        headers: testRequestHeaders("DELETE", manager.auth),
      });

      expect(response.statusCode).toBe(409);
      expect(isProblemDetails(response)).toBe(true);
      const again = await readTree(manager.auth);
      expect(
        flatten(categoryOf(again.body, "Food")).some((node) => node.id === starter.id),
      ).toBe(true);
    });

    it("refuses delete when an active child still uses the node", async () => {
      const manager = await makeMember(["Manager"]);
      await readTree(manager.auth);
      const app = await getTestApp();
      const parent = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { label: "Tacos", mainCategory: "Food" },
      });
      const parentId = (parent.json() as { id: string }).id;
      await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { label: "Al pastor", mainCategory: "Food", parentId },
      });
      const response = await app.inject({
        method: "DELETE",
        url: `${treeUrl}/${parentId}`,
        headers: testRequestHeaders("DELETE", manager.auth),
      });

      expect(response.statusCode).toBe(409);
      expect(isProblemDetails(response)).toBe(true);
      expect(detail(response)).toContain("Al pastor");
    });

    it("refuses delete when an active business good uses the node", async () => {
      const manager = await makeMember(["Manager"]);
      await readTree(manager.auth);
      const app = await getTestApp();
      const created = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { label: "Tacos", mainCategory: "Food" },
      });
      const id = (created.json() as { id: string }).id;
      await BusinessGood.create({
        businessId,
        name: "Pastor taco",
        keyword: "taco",
        mainCategory: "Food",
        subCategory: id,
        onMenu: true,
        available: true,
        sellingPrice: 9,
      });
      const response = await app.inject({
        method: "DELETE",
        url: `${treeUrl}/${id}`,
        headers: testRequestHeaders("DELETE", manager.auth),
      });

      expect(response.statusCode).toBe(409);
      expect(isProblemDetails(response)).toBe(true);
      expect(detail(response)).toContain("Pastor taco");
    });
  });

  describe("attempt idempotency", () => {
    it("requires a key on create, replays the first node, and keeps a new-key label collision a conflict", async () => {
      const manager = await makeMember(["Manager"]);
      await readTree(manager.auth);
      const app = await getTestApp();
      const payload = { label: "Tacos", mainCategory: "Food" };

      const { first } = await expectIdempotentReplay({
        inject: (options) => app.inject(options),
        request: {
          method: "POST",
          url: treeUrl,
          authorization: manager.auth,
          payload,
        },
        key: "subcategory-create-retry",
        expectedStatus: 201,
        differentPayload: { label: "Pizza", mainCategory: "Food" },
        readState: () =>
          Subcategory.countDocuments({ businessId, label: "Tacos" }),
      });
      expect(first.json()).toMatchObject({ label: "Tacos" });

      const collision = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload,
      });
      expect(collision.statusCode).toBe(409);
      expect(isProblemDetails(collision)).toBe(true);
      await expect(
        Subcategory.countDocuments({ businessId, label: "Tacos" }),
      ).resolves.toBe(1);
    });

    it("replays a committed non-transactional create after an internal server failure", async () => {
      const manager = await makeMember(["Manager"]);
      await readTree(manager.auth);
      const app = await getTestApp();
      const payload = { label: "Lost Reply Tacos", mainCategory: "Food" };

      const { retry } = await expectLostReplyReplay({
        inject: (options) => app.inject(options),
        request: {
          method: "POST",
          url: treeUrl,
          authorization: manager.auth,
          payload,
        },
        key: "subcategory-create-lost-reply",
        expectedStatus: 201,
        checkCommitted: async () => {
          await expect(
            Subcategory.countDocuments({
              businessId,
              label: "Lost Reply Tacos",
            }),
          ).resolves.toBe(1);
        },
      });

      expect(retry.json()).toMatchObject({ label: "Lost Reply Tacos" });
      await expect(
        Subcategory.countDocuments({
          businessId,
          label: "Lost Reply Tacos",
        }),
      ).resolves.toBe(1);
    });

    it("replays delete retries", async () => {
      const manager = await makeMember(["Manager"]);
      await readTree(manager.auth);
      const app = await getTestApp();
      const created = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { label: "Tacos", mainCategory: "Food" },
      });
      const id = (created.json() as { id: string }).id;

      await expectIdempotentReplay({
        inject: (options) => app.inject(options),
        request: {
          method: "DELETE",
          url: `${treeUrl}/${id}`,
          authorization: manager.auth,
        },
        key: "subcategory-delete-retry",
        expectedStatus: 200,
        readState: async () => {
          const doc = await Subcategory.findById(id)
            .setOptions({ includeDeleted: true })
            .select("deleted")
            .lean();
          return doc?.deleted === true;
        },
      });
    });

    it("keeps field edits natural repeats without a key", async () => {
      const manager = await makeMember(["Manager"]);
      await readTree(manager.auth);
      const app = await getTestApp();
      const created = await app.inject({
        method: "POST",
        url: treeUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { label: "Tacos", mainCategory: "Food" },
      });
      const id = (created.json() as { id: string }).id;
      const edit = { label: "Sides" };

      for (let i = 0; i < 2; i += 1) {
        const response = await app.inject({
          method: "PATCH",
          url: `${treeUrl}/${id}`,
          headers: { authorization: manager.auth },
          payload: edit,
        });
        expect(response.statusCode).toBe(200);
        expect(isJson(response)).toBe(true);
      }

      const keyedEdit = await app.inject({
        method: "PATCH",
        url: `${treeUrl}/${id}`,
        headers: {
          authorization: manager.auth,
          "Idempotency-Key": "subcategory-natural-key",
        },
        payload: edit,
      });
      expect(keyedEdit.statusCode).toBe(200);
      expect(keyedEdit.headers["idempotency-key"]).toBe(
        "subcategory-natural-key",
      );
    });
  });
});
