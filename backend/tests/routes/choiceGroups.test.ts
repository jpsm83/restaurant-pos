/**
 * Choice-group HTTP seam — CRUD, access, uniqueness, ordered list, delete
 * in-use naming, and isolation. Failures are RFC 9457 problem details.
 * Writes never audit or push live events.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { Types } from "mongoose";
import type { ChoiceGroupView } from "restaurant-pos-packages/interfaces/IChoiceGroup";

import { generateTestToken, getTestApp } from "../setup.ts";
import {
  expectIdempotentReplay,
  testRequestHeaders,
} from "../helpers/idempotency.ts";
import AuditEntry from "../../src/models/auditEntry.ts";
import ChoiceGroup from "../../src/models/choiceGroup.ts";
import Employee from "../../src/models/employee.ts";
import Notification from "../../src/models/notification.ts";
import User from "../../src/models/user.ts";
import {
  createTestBusiness,
  createTestBusinessGood,
  createTestOwnerCompany,
} from "../helpers/fixtures.ts";
import {
  errorPaths,
  isProblemDetails,
} from "../helpers/problemDetails.ts";
import {
  readSubcategoryTree,
  seedDefaultSubcategories,
} from "../../src/subcategories/subcategoryTree.ts";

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

const donenessBody = {
  name: "Doneness",
  required: true,
  choices: [
    { label: "Rare" },
    { label: "Medium" },
    { label: "Well done" },
  ],
};

describe("Choice group routes", () => {
  let businessId: Types.ObjectId;
  let ownerUserId: Types.ObjectId;
  let ownerAuth: string;
  let groupsUrl: string;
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
    groupsUrl = `/api/v1/business/${businessId}/choice-groups`;

    await seedDefaultSubcategories(String(businessId));
    const tree = await readSubcategoryTree(String(businessId));
    const food = tree.categories.find((entry) => entry.mainCategory === "Food");
    starterId = food?.nodes.find((node) => node.label === "Starter")?.id ?? "";
  });

  describe("GET /api/v1/business/:businessId/choice-groups", () => {
    it("refuses an unauthenticated read", async () => {
      const app = await getTestApp();
      const response = await app.inject({ method: "GET", url: groupsUrl });

      expect(response.statusCode).toBe(401);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("refuses a caller with no access to the venue", async () => {
      const outsider = await makeUser();
      const app = await getTestApp();
      const response = await app.inject({
        method: "GET",
        url: groupsUrl,
        headers: { authorization: outsider.auth },
      });

      expect(response.statusCode).toBe(403);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("lists groups ordered by name and hides another venue's groups", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      await app.inject({
        method: "POST",
        url: groupsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: donenessBody,
      });
      await app.inject({
        method: "POST",
        url: groupsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: {
          name: "Spice",
          required: false,
          choices: [{ label: "Mild" }, { label: "Hot" }],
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
        url: `/api/v1/business/${otherBusiness._id}/choice-groups`,
        headers: testRequestHeaders("POST", otherAuth),
        payload: {
          name: "Secret",
          required: true,
          choices: [{ label: "A" }],
        },
      });

      const response = await app.inject({
        method: "GET",
        url: groupsUrl,
        headers: { authorization: manager.auth },
      });

      expect(response.statusCode).toBe(200);
      expect(isJson(response)).toBe(true);
      const body = response.json() as ChoiceGroupView[];
      expect(body.map((row) => row.name)).toEqual(["Doneness", "Spice"]);
      expect(body.map((row) => row.name)).not.toContain("Secret");
    });

    it.each(["employee", "supervisor"] as const)(
      "lets a %s read the list",
      async (layer) => {
        const role = layer === "employee" ? "Waiter" : "Supervisor";
        const member = await makeMember([role]);
        const app = await getTestApp();
        const response = await app.inject({
          method: "GET",
          url: groupsUrl,
          headers: { authorization: member.auth },
        });

        expect(response.statusCode).toBe(200);
        expect(isJson(response)).toBe(true);
        expect(response.json()).toEqual([]);
      },
    );
  });

  describe("GET /api/v1/business/:businessId/choice-groups/:choiceGroupId", () => {
    it("returns not-found for a missing group of this business", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "GET",
        url: `${groupsUrl}/${new Types.ObjectId()}`,
        headers: { authorization: manager.auth },
      });

      expect(response.statusCode).toBe(404);
      expect(isProblemDetails(response)).toBe(true);
    });
  });

  describe("POST /api/v1/business/:businessId/choice-groups", () => {
    it("lets a manager create a group", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: groupsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: donenessBody,
      });

      expect(response.statusCode).toBe(201);
      expect(isJson(response)).toBe(true);
      expect(response.json()).toMatchObject({
        name: "Doneness",
        required: true,
        choices: donenessBody.choices,
      });
      expect((response.json() as ChoiceGroupView).id).toBeTruthy();
    });

    it("lets an Owner create a group without Employee membership", async () => {
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: groupsUrl,
        headers: testRequestHeaders("POST", ownerAuth),
        payload: donenessBody,
      });

      expect(response.statusCode).toBe(201);
      expect(isJson(response)).toBe(true);
    });

    it("refuses a duplicate name among active groups", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      await app.inject({
        method: "POST",
        url: groupsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: donenessBody,
      });
      const response = await app.inject({
        method: "POST",
        url: groupsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: donenessBody,
      });

      expect(response.statusCode).toBe(409);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("writes no audit entry and no in-app notification", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const response = await app.inject({
        method: "POST",
        url: groupsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: donenessBody,
      });

      expect(response.statusCode).toBe(201);
      expect(await AuditEntry.countDocuments()).toBe(0);
      expect(await Notification.countDocuments()).toBe(0);
    });

    it("rejects unknown fields and a client payment id", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const unknown = await app.inject({
        method: "POST",
        url: groupsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { ...donenessBody, extra: true },
      });
      expect(unknown.statusCode).toBe(400);
      expect(isProblemDetails(unknown)).toBe(true);
      expect(errorPaths(unknown).length).toBeGreaterThan(0);

      const payment = await app.inject({
        method: "POST",
        url: groupsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: { ...donenessBody, paymentId: "pay-1" },
      });
      expect(payment.statusCode).toBe(400);
      expect(isProblemDetails(payment)).toBe(true);
    });

    it.each(["employee", "supervisor"] as const)(
      "refuses a %s write",
      async (layer) => {
        const role = layer === "employee" ? "Waiter" : "Supervisor";
        const member = await makeMember([role]);
        const app = await getTestApp();
        const response = await app.inject({
          method: "POST",
          url: groupsUrl,
          headers: testRequestHeaders("POST", member.auth),
          payload: donenessBody,
        });

        expect(response.statusCode).toBe(403);
        expect(isProblemDetails(response)).toBe(true);
      },
    );
  });

  describe("PATCH /api/v1/business/:businessId/choice-groups/:choiceGroupId", () => {
    it("edits name, required flag, and choices", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const created = await app.inject({
        method: "POST",
        url: groupsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: donenessBody,
      });
      const id = (created.json() as ChoiceGroupView).id;

      const response = await app.inject({
        method: "PATCH",
        url: `${groupsUrl}/${id}`,
        headers: { authorization: manager.auth },
        payload: {
          name: "Spice",
          required: false,
          choices: [{ label: "Mild" }, { label: "Hot" }],
        },
      });

      expect(response.statusCode).toBe(200);
      expect(isJson(response)).toBe(true);
      expect(response.json()).toMatchObject({
        id,
        name: "Spice",
        required: false,
        choices: [{ label: "Mild" }, { label: "Hot" }],
      });
    });
  });

  describe("DELETE /api/v1/business/:businessId/choice-groups/:choiceGroupId", () => {
    it("soft-deletes an unused group", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const created = await app.inject({
        method: "POST",
        url: groupsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: donenessBody,
      });
      const id = (created.json() as ChoiceGroupView).id;

      const response = await app.inject({
        method: "DELETE",
        url: `${groupsUrl}/${id}`,
        headers: testRequestHeaders("DELETE", manager.auth),
      });
      expect(response.statusCode).toBe(204);

      const list = await app.inject({
        method: "GET",
        url: groupsUrl,
        headers: { authorization: manager.auth },
      });
      expect(list.json()).toEqual([]);
    });

    it("refuses delete while an active good assigns it and names those goods", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const created = await app.inject({
        method: "POST",
        url: groupsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: donenessBody,
      });
      const id = (created.json() as ChoiceGroupView).id;

      await createTestBusinessGood({
        businessId,
        subcategoryId: starterId,
        name: "Steak",
        choiceGroupIds: [id],
      });

      const response = await app.inject({
        method: "DELETE",
        url: `${groupsUrl}/${id}`,
        headers: testRequestHeaders("DELETE", manager.auth),
      });

      expect(response.statusCode).toBe(409);
      expect(isProblemDetails(response)).toBe(true);
      expect(response.json()).toMatchObject({
        errors: [{ path: "goods", message: "Steak" }],
      });
    });
  });

  describe("attempt idempotency", () => {
    it("requires a key on create, replays the first group, and keeps a new-key name collision a conflict", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();

      const { first } = await expectIdempotentReplay({
        inject: (options) => app.inject(options),
        request: {
          method: "POST",
          url: groupsUrl,
          authorization: manager.auth,
          payload: donenessBody,
        },
        key: "choice-group-create-retry",
        expectedStatus: 201,
        differentPayload: { ...donenessBody, name: "Spice" },
        readState: () =>
          ChoiceGroup.countDocuments({ businessId, name: "Doneness" }),
      });
      expect(first.json()).toMatchObject({ name: "Doneness" });

      const collision = await app.inject({
        method: "POST",
        url: groupsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: donenessBody,
      });
      expect(collision.statusCode).toBe(409);
      expect(isProblemDetails(collision)).toBe(true);
      await expect(
        ChoiceGroup.countDocuments({ businessId, name: "Doneness" }),
      ).resolves.toBe(1);
    });

    it("replays delete retries", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const created = await app.inject({
        method: "POST",
        url: groupsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: donenessBody,
      });
      const id = (created.json() as ChoiceGroupView).id;

      await expectIdempotentReplay({
        inject: (options) => app.inject(options),
        request: {
          method: "DELETE",
          url: `${groupsUrl}/${id}`,
          authorization: manager.auth,
        },
        key: "choice-group-delete-retry",
        expectedStatus: 204,
        readState: async () => {
          const doc = await ChoiceGroup.findById(id)
            .setOptions({ includeDeleted: true })
            .select("deleted")
            .lean();
          return doc?.deleted === true;
        },
      });
    });

    it("keeps field edits natural repeats without a key", async () => {
      const manager = await makeMember(["Manager"]);
      const app = await getTestApp();
      const created = await app.inject({
        method: "POST",
        url: groupsUrl,
        headers: testRequestHeaders("POST", manager.auth),
        payload: donenessBody,
      });
      const id = (created.json() as ChoiceGroupView).id;
      const edit = {
        name: "Doneness",
        required: true,
        choices: [{ label: "Rare" }, { label: "Medium" }, { label: "Well done" }],
      };

      for (let i = 0; i < 2; i += 1) {
        const response = await app.inject({
          method: "PATCH",
          url: `${groupsUrl}/${id}`,
          headers: { authorization: manager.auth },
          payload: edit,
        });
        expect(response.statusCode).toBe(200);
        expect(isJson(response)).toBe(true);
      }

      const keyedEdit = await app.inject({
        method: "PATCH",
        url: `${groupsUrl}/${id}`,
        headers: {
          authorization: manager.auth,
          "Idempotency-Key": "choice-group-natural-key",
        },
        payload: edit,
      });
      expect(keyedEdit.statusCode).toBe(200);
      expect(keyedEdit.headers["idempotency-key"]).toBe(
        "choice-group-natural-key",
      );
    });
  });
});
