/**
 * Batches Routes Tests — `POST /api/v1/batches` (send a batch).
 *
 * Covers the HTTP boundary: server-issued identification code, one `Sent`
 * slice, orders marked `Sent`, price-match refusal, client-supplied
 * server-owned fields rejected, tenancy/authorization refusals, and RFC 9457
 * problem documents on invalid input.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { Types } from "mongoose";
import { getTestApp, generateTestToken } from "../setup.ts";
import { injectWithRouteAuth } from "../helpers/auth.ts";
import { createTestBusiness } from "../helpers/fixtures.ts";
import Batch from "../../src/models/batch.ts";
import Order from "../../src/models/order.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import SalesPoint from "../../src/models/salesPoint.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import User from "../../src/models/user.ts";
import Employee from "../../src/models/employee.ts";

vi.mock("../../src/inventories/updateDynamicCountSupplierGood.ts", () => ({
  default: vi.fn(async () => true as const),
}));

const expectProblem = (
  response: {
    statusCode: number;
    headers: Record<string, unknown>;
    json: () => any;
  },
  status: number,
  typeSlug: string,
) => {
  expect(response.statusCode).toBe(status);
  expect(response.headers["content-type"]).toContain("application/problem+json");
  const body = response.json();
  expect(body.type).toBe(`https://restaurant-pos.app/errors/${typeSlug}`);
  expect(body.status).toBe(status);
  return body;
};

describe("Batches Routes", () => {
  let businessId: Types.ObjectId;
  let businessGoodId: Types.ObjectId;
  let salesInstanceId: Types.ObjectId;
  let employeeUserId: Types.ObjectId;
  let employeeAuth: string;

  const createDraft = (overrides: Record<string, unknown> = {}) =>
    Order.create({
      businessId,
      salesInstanceId,
      businessGoodId,
      dailyReferenceNumber: 1,
      billingStatus: "Open",
      orderStatus: "Draft",
      orderGrossPrice: 12.99,
      orderNetPrice: 12.99,
      orderCostPrice: 4,
      ...overrides,
    });

  const sendBody = (orderIds: string[], extra: Record<string, unknown> = {}) => ({
    orderIds,
    ...extra,
  });

  beforeEach(async () => {
    const business = await createTestBusiness({
      tradeName: "Test Restaurant",
      legalName: "Test Restaurant LLC",
      email: "test@restaurant.com",
      phoneNumber: "1234567890",
      taxNumber: "TAX-001",
      currencyTrade: "USD",
      address: {
        country: "USA",
        state: "CA",
        city: "LA",
        street: "Main St",
        buildingNumber: "123",
        postCode: "90001",
      },
    });
    businessId = business._id;

    const salesPoint = await SalesPoint.create({
      businessId,
      salesPointName: "Main Counter",
      salesPointType: "Counter",
    });
    const salesInstance = await SalesInstance.create({
      businessId,
      salesPointId: salesPoint._id,
      dailyReferenceNumber: 1,
      guests: 2,
      salesInstanceStatus: "Occupied",
    });
    salesInstanceId = salesInstance._id;

    const businessGood = await BusinessGood.create({
      businessId,
      name: "Burger",
      keyword: "burger",
      mainCategory: "Food",
      onMenu: true,
      available: true,
      sellingPrice: 12.99,
      costPrice: 4,
    });
    businessGoodId = businessGood._id;

    const employeeUser = await User.create({
      personalDetails: {
        email: `employee-${Date.now()}@test.com`,
        password: "hashedpassword",
        firstName: "Test",
        lastName: "Employee",
      },
    });
    employeeUserId = employeeUser._id;

    await Employee.create({
      businessId,
      userId: employeeUserId,
      allEmployeeRoles: ["Waiter"],
      taxNumber: `EMP-TAX-${Date.now()}`,
      joinDate: new Date(),
      active: true,
      onDuty: true,
      vacationDaysPerYear: 20,
    });

    employeeAuth = await generateTestToken({
      id: String(employeeUserId),
      email: employeeUser.personalDetails.email,
      type: "user",
      role: "Waiter",
    });
  });

  describe("POST /api/v1/batches", () => {
    it("returns 401 without authentication", async () => {
      const app = await getTestApp();
      const draft = await createDraft();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/batches",
        payload: sendBody([String(draft._id)]),
      });

      expect(response.statusCode).toBe(401);
    });

    it("sends a batch and returns the server-issued code and Sent orders", async () => {
      const app = await getTestApp();
      const first = await createDraft();
      const second = await createDraft();

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: { authorization: employeeAuth },
        payload: sendBody([String(first._id), String(second._id)]),
      });

      expect(response.statusCode, response.body).toBe(201);
      expect(response.headers["content-type"]).toContain("application/json");
      const body = response.json();

      expect(body.batch.identificationCode).toMatch(/^\d{6}[a-z]{3}\d{4}$/);
      expect(body.batch.slices).toHaveLength(1);
      expect(body.batch.slices[0].fulfilmentStatus).toBe("Sent");
      expect(body.batch.sentAsRole).toBe("employee");

      expect(body.orders).toHaveLength(2);
      for (const order of body.orders) {
        expect(order.orderStatus).toBe("Sent");
        expect(order.batchId).toBe(String(body.batch._id));
      }

      const storedBatch = await Batch.findById(body.batch._id).lean();
      expect(storedBatch?.identificationCode).toBe(body.batch.identificationCode);
      expect(storedBatch?.businessId.equals(businessId)).toBe(true);
    });

    it("marks the drafts immutable in the database", async () => {
      const app = await getTestApp();
      const draft = await createDraft();

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: { authorization: employeeAuth },
        payload: sendBody([String(draft._id)]),
      });
      expect(response.statusCode).toBe(201);

      const stored = await Order.findById(draft._id).lean();
      expect(stored?.orderStatus).toBe("Sent");
      expect(stored?.batchId).toBeDefined();
      expect(stored?.orderNetPrice).toBe(12.99);
      expect(stored?.orderCostPrice).toBe(4);
    });

    it("returns a validation problem for a missing or empty orderIds array", async () => {
      const app = await getTestApp();

      const empty = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: { authorization: employeeAuth },
        payload: { orderIds: [] },
      });
      const missing = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: { authorization: employeeAuth },
        payload: {},
      });

      expectProblem(empty, 400, "validation");
      expectProblem(missing, 400, "validation");
    });

    it("returns a validation problem for a malformed orderId", async () => {
      const app = await getTestApp();

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: { authorization: employeeAuth },
        payload: sendBody(["invalid-id"]),
      });

      expectProblem(response, 400, "validation");
    });

    it.each(["identificationCode", "fulfilmentStatus", "orderStatus", "batchId"])(
      "rejects the server-owned field %s",
      async (field) => {
        const app = await getTestApp();
        const draft = await createDraft();

        const response = await injectWithRouteAuth(app, {
          method: "POST",
          url: "/api/v1/batches",
          headers: { authorization: employeeAuth },
          payload: sendBody([String(draft._id)], { [field]: "x" }),
        });

        expectProblem(response, 400, "validation");
      },
    );

    it("rejects a send when the client price does not match the server recomputation", async () => {
      const app = await getTestApp();
      const draft = await createDraft({ orderNetPrice: 5 });

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: { authorization: employeeAuth },
        payload: sendBody([String(draft._id)]),
      });

      const body = expectProblem(response, 400, "bad-request");
      expect(body.detail).toBe(
        "Order price or promotion does not match server calculation",
      );
      expect(await Batch.countDocuments({ businessId })).toBe(0);
    });

    it("refuses a send containing a non-draft order", async () => {
      const app = await getTestApp();
      const draft = await createDraft();
      const sent = await createDraft({ orderStatus: "Sent" });

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: { authorization: employeeAuth },
        payload: sendBody([String(draft._id), String(sent._id)]),
      });

      const body = expectProblem(response, 409, "conflict");
      expect(body.detail).toBe("Only draft orders can be sent!");
    });

    it("refuses a send when a draft order is not found", async () => {
      const app = await getTestApp();

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: { authorization: employeeAuth },
        payload: sendBody([new Types.ObjectId().toString()]),
      });

      const body = expectProblem(response, 404, "not-found");
      expect(body.detail).toBe("Draft order not found!");
    });

    it("refuses a send spanning more than one tab", async () => {
      const app = await getTestApp();
      const draft = await createDraft();
      const otherInstance = await SalesInstance.create({
        businessId,
        salesPointId: new Types.ObjectId(),
        dailyReferenceNumber: 1,
        guests: 2,
        salesInstanceStatus: "Occupied",
      });
      const otherDraft = await createDraft({ salesInstanceId: otherInstance._id });

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: { authorization: employeeAuth },
        payload: sendBody([String(draft._id), String(otherDraft._id)]),
      });

      const body = expectProblem(response, 400, "bad-request");
      expect(body.detail).toBe("All orders must be on the same tab");
    });

    it("refuses a customer with no membership at the business", async () => {
      const app = await getTestApp();
      const draft = await createDraft();

      // injectWithRouteAuth supplies a route-test customer token (no membership).
      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        payload: sendBody([String(draft._id)]),
      });

      expectProblem(response, 403, "forbidden");
      expect(await Batch.countDocuments({ businessId })).toBe(0);
    });
  });
});
