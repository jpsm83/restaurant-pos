/**
 * Draft order lifecycle — POST /orders (create a draft), PATCH /orders/:orderId
 * (edit a draft) and DELETE /orders/:orderId (remove a draft).
 *
 * A draft moves no stock and sits in no batch; it is freely editable and only
 * the tab's staff (employee layer and above) may create, edit or remove it.
 * Choice selections are validated against the groups the main good offers.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { Types } from "mongoose";
import { getTestApp, generateTestToken } from "../setup.ts";
import { injectWithRouteAuth } from "../helpers/auth.ts";
import { markAttemptInFlight, testRequestHeaders } from "../helpers/idempotency.ts";
import {
  createTestBusiness,
  createTestEmployeeMembership,
} from "../helpers/fixtures.ts";
import Order from "../../src/models/order.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import SalesPoint from "../../src/models/salesPoint.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import ChoiceGroup from "../../src/models/choiceGroup.ts";
import User from "../../src/models/user.ts";
import updateDynamicCountSupplierGood from "../../src/inventories/updateDynamicCountSupplierGood.ts";

vi.mock("../../src/inventories/updateDynamicCountSupplierGood.ts", () => ({
  default: vi.fn(async () => true as const),
}));

const stockUpdate = vi.mocked(updateDynamicCountSupplierGood);

const addr = {
  country: "USA",
  state: "CA",
  city: "LA",
  street: "Main",
  buildingNumber: "1",
  postCode: "90001",
};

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

async function createEmployee(
  businessId: Types.ObjectId,
  label: string,
): Promise<{ userId: Types.ObjectId; auth: string }> {
  const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const user = await User.create({
    personalDetails: {
      email: `${label}-${unique}@test.com`,
      password: "hashedpassword",
      firstName: label,
      lastName: "Employee",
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
  await createTestEmployeeMembership({
    businessId,
    userId: user._id,
    roles: ["Waiter"],
  });
  const auth = await generateTestToken({
    id: String(user._id),
    email: user.personalDetails.email,
    type: "user",
    role: "Customer",
  });
  return { userId: user._id, auth };
}

describe("Draft order lifecycle", () => {
  let businessId: Types.ObjectId;
  let otherBusinessId: Types.ObjectId;
  let salesPointId: Types.ObjectId;
  let salesInstanceId: Types.ObjectId;
  let goodId: Types.ObjectId;
  let requiredGroupId: Types.ObjectId;
  let optionalGroupId: Types.ObjectId;
  let employeeAuth: string;
  let otherEmployeeAuth: string;

  const draftLine = (overrides: Record<string, unknown> = {}) => ({
    businessGoodId: goodId.toString(),
    orderGrossPrice: 20,
    orderNetPrice: 20,
    orderCostPrice: 8,
    choiceSelections: [
      { choiceGroupId: requiredGroupId.toString(), choiceLabel: "Medium" },
    ],
    ...overrides,
  });

  const draftBody = (overrides: Record<string, unknown> = {}) => ({
    ...draftLine(),
    salesInstanceId: salesInstanceId.toString(),
    businessId: businessId.toString(),
    dailyReferenceNumber: 1,
    ...overrides,
  });

  beforeEach(async () => {
    stockUpdate.mockClear();

    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const business = await createTestBusiness({
      tradeName: `Draft-${unique}`,
      legalName: `Draft LLC ${unique}`,
      email: `draft-${unique}@restaurant.com`,
      phoneNumber: "1234567890",
      taxNumber: `TAX-D-${unique}`,
      currencyTrade: "USD",
      address: addr,
    });
    businessId = business._id;

    const other = await createTestBusiness({
      tradeName: `Other-${unique}`,
      legalName: `Other LLC ${unique}`,
      email: `other-${unique}@restaurant.com`,
      phoneNumber: "1234567890",
      taxNumber: `TAX-O-${unique}`,
      currencyTrade: "USD",
      address: addr,
    });
    otherBusinessId = other._id;

    const salesPoint = await SalesPoint.create({
      businessId,
      salesPointName: "Main Counter",
      salesPointType: "Counter",
    });
    salesPointId = salesPoint._id;

    const salesInstance = await SalesInstance.create({
      businessId,
      salesPointId,
      dailyReferenceNumber: 1,
      guests: 2,
      salesInstanceStatus: "Occupied",
    });
    salesInstanceId = salesInstance._id;

    requiredGroupId = (
      await ChoiceGroup.create({
        businessId,
        name: "Doneness",
        required: true,
        choices: [{ label: "Rare" }, { label: "Medium" }, { label: "Well done" }],
      })
    )._id;

    optionalGroupId = (
      await ChoiceGroup.create({
        businessId,
        name: "Spice",
        required: false,
        choices: [{ label: "Mild" }, { label: "Hot" }],
      })
    )._id;

    const good = await BusinessGood.create({
      businessId,
      name: "Steak",
      keyword: "steak",
      mainCategory: "Food",
      onMenu: true,
      available: true,
      sellingPrice: 20,
      costPrice: 8,
      choiceGroupIds: [requiredGroupId, optionalGroupId],
    });
    goodId = good._id;

    const employee = await createEmployee(businessId, "waiter");
    employeeAuth = employee.auth;

    const otherEmployee = await createEmployee(otherBusinessId, "other-waiter");
    otherEmployeeAuth = otherEmployee.auth;
  });

  describe("POST /api/v1/orders (create draft)", () => {
    it("creates a draft that moves no stock and sits in no batch", async () => {
      const app = await getTestApp();

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/orders",
        headers: testRequestHeaders("POST", employeeAuth),
        payload: draftBody(),
      });

      expect(response.statusCode, response.body).toBe(201);
      const body = response.json();
      expect(body.orderStatus).toBe("Draft");
      expect(body.billingStatus).toBe("Open");
      expect(body.choiceSelections).toEqual([
        { choiceGroupId: requiredGroupId.toString(), choiceLabel: "Medium" },
      ]);
      expect(body.orderGrossPrice).toBe(20);
      expect(body.orderCostPrice).toBe(8);

      expect(stockUpdate).not.toHaveBeenCalled();

      const stored = await Order.findById(body._id).lean();
      expect(stored?.orderStatus).toBe("Draft");
      expect(stored?.businessGoodId.toString()).toBe(goodId.toString());
    });

    it("stamps the server-recomputed cost instead of the client's estimate", async () => {
      const app = await getTestApp();

      // The POS sends cost 0 (goods projections carry no costPrice); the
      // stored good costs 8, and that is what the draft must record so
      // the send-time cost match can ever pass from the POS.
      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/orders",
        headers: testRequestHeaders("POST", employeeAuth),
        payload: draftBody({ orderCostPrice: 0 }),
      });

      expect(response.statusCode, response.body).toBe(201);
      expect(response.json().orderCostPrice).toBe(8);
    });

    it("rejects client-supplied price components", async () => {
      const app = await getTestApp();

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/orders",
        headers: testRequestHeaders("POST", employeeAuth),
        payload: draftBody({
          components: [
            {
              businessGoodId: goodId.toString(),
              sellingPrice: 1,
              taxCategory: "Food",
            },
          ],
        }),
      });

      expectProblem(response, 400, "validation");
      expect(await Order.countDocuments({ businessId })).toBe(0);
    });

    it("stores a kitchen comment without leaking billing-reason fields", async () => {
      const app = await getTestApp();

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/orders",
        headers: testRequestHeaders("POST", employeeAuth),
        payload: draftBody({ comments: "Less salt, allergy — see manager" }),
      });

      expect(response.statusCode, response.body).toBe(201);
      const body = response.json();
      expect(body.comments).toBe("Less salt, allergy — see manager");
      expect(body).not.toHaveProperty("billingReasonCode");
      expect(body).not.toHaveProperty("billingReasonNote");

      const stored = await Order.findById(body._id)
        .select("+billingReasonCode +billingReasonNote")
        .lean();
      expect(stored?.comments).toBe("Less salt, allergy — see manager");
      expect(stored?.billingReasonCode).toBeUndefined();
      expect(stored?.billingReasonNote).toBeUndefined();
    });

    it("accepts an optional group left empty", async () => {
      const app = await getTestApp();

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/orders",
        headers: testRequestHeaders("POST", employeeAuth),
        payload: draftBody({
          choiceSelections: [
            { choiceGroupId: requiredGroupId.toString(), choiceLabel: "Medium" },
          ],
        }),
      });

      expect(response.statusCode, response.body).toBe(201);
    });

    it("refuses a required group left unchosen", async () => {
      const app = await getTestApp();

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/orders",
        headers: testRequestHeaders("POST", employeeAuth),
        payload: draftBody({ choiceSelections: [] }),
      });

      const body = expectProblem(response, 400, "bad-request");
      expect(body.detail).toBe("Choice group 'Doneness' requires a choice!");
      expect(stockUpdate).not.toHaveBeenCalled();
    });

    it("refuses two choices for the same group", async () => {
      const app = await getTestApp();

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/orders",
        headers: testRequestHeaders("POST", employeeAuth),
        payload: draftBody({
          choiceSelections: [
            { choiceGroupId: requiredGroupId.toString(), choiceLabel: "Rare" },
            { choiceGroupId: requiredGroupId.toString(), choiceLabel: "Medium" },
          ],
        }),
      });

      const body = expectProblem(response, 400, "bad-request");
      expect(body.detail).toBe("Only one choice per group is allowed!");
    });

    it("refuses a choice group the good does not offer", async () => {
      const app = await getTestApp();
      const otherGroup = await ChoiceGroup.create({
        businessId,
        name: "Side",
        required: false,
        choices: [{ label: "Fries" }],
      });

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/orders",
        headers: testRequestHeaders("POST", employeeAuth),
        payload: draftBody({
          choiceSelections: [
            { choiceGroupId: requiredGroupId.toString(), choiceLabel: "Medium" },
            { choiceGroupId: otherGroup._id.toString(), choiceLabel: "Fries" },
          ],
        }),
      });

      const body = expectProblem(response, 400, "bad-request");
      expect(body.detail).toBe("Choice group is not offered by this business good!");
    });

    it("refuses an unknown choice label", async () => {
      const app = await getTestApp();

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/orders",
        headers: testRequestHeaders("POST", employeeAuth),
        payload: draftBody({
          choiceSelections: [
            { choiceGroupId: requiredGroupId.toString(), choiceLabel: "Raw" },
          ],
        }),
      });

      const body = expectProblem(response, 400, "bad-request");
      expect(body.detail).toBe(
        "Choice label 'Raw' is not offered by group 'Doneness'!",
      );
    });

    it("returns 401 without authentication", async () => {
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/orders",
        payload: draftBody(),
      });

      expect(response.statusCode).toBe(401);
    });

    it("returns 403 for a customer with no business membership", async () => {
      const app = await getTestApp();
      const customer = await User.create({
        personalDetails: {
          email: `customer-${Date.now()}@test.com`,
          password: "hashedpassword",
          firstName: "Customer",
          lastName: "None",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: addr,
          idNumber: `ID-${Date.now()}`,
          idType: "Passport",
          username: `customer-${Date.now()}`,
        },
        allUserRoles: ["Customer"],
      });
      const customerAuth = await generateTestToken({
        id: String(customer._id),
        email: customer.personalDetails.email,
        type: "user",
        role: "Customer",
      });

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/orders",
        headers: testRequestHeaders("POST", customerAuth),
        payload: draftBody(),
      });

      expectProblem(response, 403, "forbidden");
      expect(stockUpdate).not.toHaveBeenCalled();
    });

    it("returns 403 for an employee of another business (cross-venue)", async () => {
      const app = await getTestApp();

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/orders",
        headers: testRequestHeaders("POST", otherEmployeeAuth),
        payload: draftBody(),
      });

      expectProblem(response, 403, "forbidden");
    });

    it("refuses a closed sales instance", async () => {
      const app = await getTestApp();
      await SalesInstance.updateOne(
        { _id: salesInstanceId },
        { $set: { salesInstanceStatus: "Closed" } },
      );

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/orders",
        headers: testRequestHeaders("POST", employeeAuth),
        payload: draftBody(),
      });

      const body = expectProblem(response, 400, "bad-request");
      expect(body.detail).toBe("SalesInstance is closed!");
      expect(stockUpdate).not.toHaveBeenCalled();
    });

    it("refuses a good from another business", async () => {
      const app = await getTestApp();
      const foreignGood = await BusinessGood.create({
        businessId: otherBusinessId,
        name: "Foreign Steak",
        keyword: "foreign",
        mainCategory: "Food",
        onMenu: true,
        available: true,
        sellingPrice: 20,
        costPrice: 8,
      });

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/orders",
        headers: testRequestHeaders("POST", employeeAuth),
        payload: draftBody({ businessGoodId: foreignGood._id.toString() }),
      });

      const body = expectProblem(response, 400, "bad-request");
      expect(body.detail).toBe("BusinessGood not found for this business!");
    });

    it("requires an Idempotency-Key and replays the same draft on retry", async () => {
      const app = await getTestApp();
      const url = "/api/v1/orders";
      const payload = draftBody();

      const missingKey = await injectWithRouteAuth(app, {
        method: "POST",
        url,
        headers: { authorization: employeeAuth },
        payload,
      });
      expectProblem(missingKey, 400, "bad-request");
      expect(await Order.countDocuments({ businessId })).toBe(0);

      const key = "create-draft-retry";
      const headers = testRequestHeaders("POST", employeeAuth, key);
      const first = await injectWithRouteAuth(app, {
        method: "POST",
        url,
        headers,
        payload,
      });
      expect(first.statusCode, first.body).toBe(201);
      expect(first.headers["idempotency-key"]).toBe(key);

      const retry = await injectWithRouteAuth(app, {
        method: "POST",
        url,
        headers,
        payload,
      });
      expect(retry.statusCode, retry.body).toBe(201);
      expect(retry.headers["idempotency-key"]).toBe(key);
      expect(retry.json()).toEqual(first.json());
      expect(await Order.countDocuments({ businessId })).toBe(1);

      const different = await injectWithRouteAuth(app, {
        method: "POST",
        url,
        headers,
        payload: { ...payload, comments: "different" },
      });
      expectProblem(different, 409, "conflict");
      expect(await Order.countDocuments({ businessId })).toBe(1);

      await markAttemptInFlight(key);
      const inFlight = await injectWithRouteAuth(app, {
        method: "POST",
        url,
        headers,
        payload,
      });
      expectProblem(inFlight, 409, "idempotency-in-progress");
      expect(await Order.countDocuments({ businessId })).toBe(1);
    });
  });

  describe("PATCH /api/v1/orders/:orderId (edit draft)", () => {
    async function createDraft(app: Awaited<ReturnType<typeof getTestApp>>) {
      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/orders",
        headers: testRequestHeaders("POST", employeeAuth),
        payload: draftBody(),
      });
      return response.json();
    }

    it("edits the main good, add-ons, choices and comment of a draft", async () => {
      const app = await getTestApp();
      const created = await createDraft(app);

      const addOn = await BusinessGood.create({
        businessId,
        name: "Extra fries",
        keyword: "fries",
        mainCategory: "Food",
        onMenu: true,
        available: true,
        addOn: true,
        sellingPrice: 3,
        costPrice: 1,
      });

      const response = await injectWithRouteAuth(app, {
        method: "PATCH",
        url: `/api/v1/orders/${created._id}`,
        headers: { authorization: employeeAuth },
        payload: {
          businessGoodId: goodId.toString(),
          addOns: [addOn._id.toString()],
          choiceSelections: [
            { choiceGroupId: requiredGroupId.toString(), choiceLabel: "Well done" },
            { choiceGroupId: optionalGroupId.toString(), choiceLabel: "Hot" },
          ],
          orderGrossPrice: 23,
          orderNetPrice: 23,
          orderCostPrice: 9,
          comments: "No sauce",
        },
      });

      expect(response.statusCode, response.body).toBe(200);
      const body = response.json();
      expect(body.choiceSelections).toEqual([
        { choiceGroupId: requiredGroupId.toString(), choiceLabel: "Well done" },
        { choiceGroupId: optionalGroupId.toString(), choiceLabel: "Hot" },
      ]);
      expect(body.comments).toBe("No sauce");
      expect(body.orderGrossPrice).toBe(23);
      expect(stockUpdate).not.toHaveBeenCalled();

      const stored = await Order.findById(created._id).lean();
      expect(stored?.addOns?.map(String)).toEqual([addOn._id.toString()]);
      expect(stored?.orderStatus).toBe("Draft");
    });

    it("clears an omitted comment on edit (full-line replacement)", async () => {
      const app = await getTestApp();
      const created = await createDraft(app);
      await Order.updateOne(
        { _id: created._id },
        { $set: { comments: "Old comment" } },
      );

      const response = await injectWithRouteAuth(app, {
        method: "PATCH",
        url: `/api/v1/orders/${created._id}`,
        headers: { authorization: employeeAuth },
        payload: {
          businessGoodId: goodId.toString(),
          choiceSelections: [
            { choiceGroupId: requiredGroupId.toString(), choiceLabel: "Medium" },
          ],
          orderGrossPrice: 20,
          orderNetPrice: 20,
          orderCostPrice: 8,
        },
      });

      expect(response.statusCode, response.body).toBe(200);
      const stored = await Order.findById(created._id).lean();
      expect(stored?.comments).toBeUndefined();
    });

    it("returns 409 when editing a sent order", async () => {
      const app = await getTestApp();
      const sent = await Order.create({
        businessId,
        businessGoodId: goodId,
        salesInstanceId,
        dailyReferenceNumber: 1,
        billingStatus: "Open",
        orderStatus: "Sent",
        orderGrossPrice: 20,
        orderNetPrice: 20,
        orderCostPrice: 8,
      });

      const response = await injectWithRouteAuth(app, {
        method: "PATCH",
        url: `/api/v1/orders/${sent._id}`,
        headers: { authorization: employeeAuth },
        payload: {
          businessGoodId: goodId.toString(),
          orderGrossPrice: 21,
          orderNetPrice: 21,
          orderCostPrice: 8,
        },
      });

      const body = expectProblem(response, 409, "conflict");
      expect(body.detail).toBe("Only draft orders can be edited!");
    });

    it("returns 403 for an employee of another business", async () => {
      const app = await getTestApp();
      const created = await createDraft(app);

      const response = await injectWithRouteAuth(app, {
        method: "PATCH",
        url: `/api/v1/orders/${created._id}`,
        headers: { authorization: otherEmployeeAuth },
        payload: {
          businessGoodId: goodId.toString(),
          orderGrossPrice: 20,
          orderNetPrice: 20,
          orderCostPrice: 8,
        },
      });

      expectProblem(response, 403, "forbidden");
    });

    it("returns 401 without authentication", async () => {
      const app = await getTestApp();
      const created = await createDraft(app);

      const response = await app.inject({
        method: "PATCH",
        url: `/api/v1/orders/${created._id}`,
        payload: { businessGoodId: goodId.toString(), orderGrossPrice: 1, orderNetPrice: 1, orderCostPrice: 1 },
      });

      expect(response.statusCode).toBe(401);
    });

    it("edits a draft to the values it already holds without an Idempotency-Key", async () => {
      const app = await getTestApp();
      const created = await createDraft(app);
      const payload = {
        businessGoodId: goodId.toString(),
        choiceSelections: [
          { choiceGroupId: requiredGroupId.toString(), choiceLabel: "Medium" },
        ],
        orderGrossPrice: 20,
        orderNetPrice: 20,
        orderCostPrice: 8,
      };

      const responses: Awaited<ReturnType<typeof app.inject>>[] = [];
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const response = await injectWithRouteAuth(app, {
          method: "PATCH",
          url: `/api/v1/orders/${created._id}`,
          headers: { authorization: employeeAuth },
          payload,
        });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.headers["idempotency-key"]).toBeUndefined();
        responses.push(response);
      }
      const { updatedAt: _firstUpdatedAt, ...firstBody } = responses[0].json();
      const { updatedAt: _secondUpdatedAt, ...secondBody } = responses[1].json();
      expect(secondBody).toEqual(firstBody);
      expect(secondBody.comments).toBeUndefined();
      const stored = await Order.findById(created._id).lean();
      expect(stored?.orderNetPrice).toBe(20);
      expect(stored?.orderStatus).toBe("Draft");
    });
  });

  describe("DELETE /api/v1/orders/:orderId (remove draft)", () => {
    it("hard-deletes a draft and leaves nothing behind", async () => {
      const app = await getTestApp();
      const created = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/orders",
        headers: testRequestHeaders("POST", employeeAuth),
        payload: draftBody(),
      });
      const draft = created.json();

      const response = await injectWithRouteAuth(app, {
        method: "DELETE",
        url: `/api/v1/orders/${draft._id}`,
        headers: testRequestHeaders("DELETE", employeeAuth),
      });

      expect(response.statusCode, response.body).toBe(204);
      expect(response.body).toBe("");

      const erased = await Order.findById(draft._id)
        .setOptions({ includeDeleted: true })
        .lean();
      expect(erased).toBeNull();
      expect(stockUpdate).not.toHaveBeenCalled();
      expect(await Order.countDocuments({ _id: draft._id })).toBe(0);
    });

    it("returns 403 for an employee of another business", async () => {
      const app = await getTestApp();
      const created = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/orders",
        headers: testRequestHeaders("POST", employeeAuth),
        payload: draftBody(),
      });
      const draft = created.json();

      const response = await injectWithRouteAuth(app, {
        method: "DELETE",
        url: `/api/v1/orders/${draft._id}`,
        headers: testRequestHeaders("DELETE", otherEmployeeAuth),
      });

      expectProblem(response, 403, "forbidden");
      expect(await Order.findById(draft._id).lean()).not.toBeNull();
    });

    it("returns 401 without authentication", async () => {
      const app = await getTestApp();
      const created = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/orders",
        headers: testRequestHeaders("POST", employeeAuth),
        payload: draftBody(),
      });
      const draft = created.json();

      const response = await app.inject({
        method: "DELETE",
        url: `/api/v1/orders/${draft._id}`,
      });

      expect(response.statusCode).toBe(401);
    });

    it("requires an Idempotency-Key and replays the first removal", async () => {
      const app = await getTestApp();
      const created = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/orders",
        headers: testRequestHeaders("POST", employeeAuth),
        payload: draftBody(),
      });
      const draft = created.json();
      const url = `/api/v1/orders/${draft._id}`;

      const missingKey = await injectWithRouteAuth(app, {
        method: "DELETE",
        url,
        headers: { authorization: employeeAuth },
      });
      expectProblem(missingKey, 400, "bad-request");
      expect(await Order.findById(draft._id).lean()).not.toBeNull();

      const key = "remove-draft-retry";
      const headers = testRequestHeaders("DELETE", employeeAuth, key);
      const first = await injectWithRouteAuth(app, {
        method: "DELETE",
        url,
        headers,
      });
      expect(first.statusCode, first.body).toBe(204);
      expect(first.body).toBe("");
      expect(first.headers["idempotency-key"]).toBe(key);
      expect(await Order.findById(draft._id).lean()).toBeNull();

      const retry = await injectWithRouteAuth(app, {
        method: "DELETE",
        url,
        headers,
      });
      expect(retry.statusCode, retry.body).toBe(204);
      expect(retry.body).toBe("");
      expect(retry.headers["idempotency-key"]).toBe(key);
      expect(await Order.findById(draft._id).lean()).toBeNull();

      await markAttemptInFlight(key);
      const inFlight = await injectWithRouteAuth(app, {
        method: "DELETE",
        url,
        headers,
      });
      expectProblem(inFlight, 409, "idempotency-in-progress");
      expect(await Order.findById(draft._id).lean()).toBeNull();
    });
  });
});
