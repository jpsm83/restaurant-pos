/**
 * SalesInstances Routes Tests - Phase 1 Module 5
 * Tests for sales instances CRUD endpoints
 *
 * Every error response is an RFC 9457 `application/problem+json` document
 * produced by the global handler, so assertions are on the problem-details
 * shape rather than a bare `{ message }`.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { Types } from "mongoose";
import { getTestApp, generateTestToken } from "../setup.ts";
import { injectWithRouteAuth } from "../helpers/auth.ts";
import { testRequestHeaders } from "../helpers/idempotency.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import SalesPoint from "../../src/models/salesPoint.ts";
import User from "../../src/models/user.ts";
import Employee from "../../src/models/employee.ts";
import Order from "../../src/models/order.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import { createTestBatch, createTestBusiness } from "../helpers/fixtures.ts";
import { paymentAttemptIdentity } from "../../src/salesInstances/paymentAttemptIdentity.ts";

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
  expect(response.headers["content-type"]).toContain(
    "application/problem+json",
  );
  const body = response.json();
  expect(body.type).toBe(`https://restaurant-pos.app/errors/${typeSlug}`);
  expect(body.status).toBe(status);
  return body;
};

describe("SalesInstances Routes", () => {
  let businessId: Types.ObjectId;
  let salesPointId: Types.ObjectId;
  let userId: Types.ObjectId;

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
      salesPointName: "Table 1",
      salesPointType: "table",
    });
    salesPointId = salesPoint._id;

    const user = await User.create({
      personalDetails: {
        email: "user@test.com",
        password: "hashedpassword",
        firstName: "Test",
        lastName: "User",
        phoneNumber: "1234567890",
        birthDate: new Date("1990-01-01"),
        gender: "Man",
        nationality: "USA",
        address: {
          country: "USA",
          state: "CA",
          city: "LA",
          street: "Main St",
          buildingNumber: "123",
          postCode: "90001",
        },
        idNumber: "ID123456",
        idType: "Passport",
        username: "testuser",
      },
      allUserRoles: ["Customer"],
    });
    userId = user._id;
  });

  describe("GET /api/v1/salesInstances", () => {
    it("lists all sales instances", async () => {
      const app = await getTestApp();

      await SalesInstance.create({
        businessId,
        salesPointId,
        dailyReferenceNumber: 1,
        guests: 4,
        salesInstanceStatus: "Occupied",
        openedByUserId: userId,
      });

      const response = await injectWithRouteAuth(app, {
        method: "GET",
        url: "/api/v1/salesInstances",
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(Array.isArray(body)).toBe(true);
      expect(body.length).toBe(1);
    });

    it("returns 404 when no sales instances exist", async () => {
      const app = await getTestApp();

      const response = await injectWithRouteAuth(app, {
        method: "GET",
        url: "/api/v1/salesInstances",
      });

      expect(response.statusCode).toBe(404);
    });

    it("returns a validation problem for an invalid includeDeleted query value", async () => {
      const app = await getTestApp();

      const response = await injectWithRouteAuth(app, {
        method: "GET",
        url: "/api/v1/salesInstances?includeDeleted=maybe",
      });

      const body = expectProblem(response, 400, "validation");
      expect(body.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: "includeDeleted" }),
        ]),
      );
    });
  });

  describe("GET /api/v1/salesInstances/:salesInstanceId", () => {
    it("gets sales instance by ID", async () => {
      const app = await getTestApp();

      const salesInstance = await SalesInstance.create({
        businessId,
        salesPointId,
        dailyReferenceNumber: 1,
        guests: 2,
        salesInstanceStatus: "Occupied",
        openedByUserId: userId,
      });

      const response = await injectWithRouteAuth(app, {
        method: "GET",
        url: `/api/v1/salesInstances/${salesInstance._id}`,
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.guests).toBe(2);
    });

    it("returns the batch identification code and that batch's orders", async () => {
      const app = await getTestApp();
      const salesInstance = await SalesInstance.create({
        businessId,
        salesPointId,
        dailyReferenceNumber: 1,
        guests: 2,
        salesInstanceStatus: "Occupied",
        openedByUserId: userId,
      });
      await SalesInstance.collection.updateOne(
        { _id: salesInstance._id },
        { $set: { salesGroup: [{ orderCode: "LEGACY", ordersIds: [] }] } },
      );
      const good = await BusinessGood.create({
        businessId,
        name: "Soup",
        keyword: `soup-${salesInstance._id}`,
        mainCategory: "Food",
        sellingPrice: 10,
        costPrice: 3,
      });
      const batch = await createTestBatch({
        identificationCode: "261215tue4361",
        businessId,
        salesInstanceId: salesInstance._id,
      });
      const order = await Order.create({
        businessId,
        businessGoodId: good._id,
        salesInstanceId: salesInstance._id,
        batchId: batch._id,
        dailyReferenceNumber: 1,
        billingStatus: "Open",
        orderStatus: "Sent",
        orderGrossPrice: 10,
        orderNetPrice: 10,
        orderCostPrice: 3,
      });
      await Order.create({
        businessId,
        businessGoodId: good._id,
        salesInstanceId: salesInstance._id,
        dailyReferenceNumber: 1,
        billingStatus: "Open",
        orderStatus: "Draft",
        orderGrossPrice: 4,
        orderNetPrice: 4,
        orderCostPrice: 1,
      });

      const response = await injectWithRouteAuth(app, {
        method: "GET",
        url: `/api/v1/salesInstances/${salesInstance._id}`,
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toContain("application/json");
      const body = response.json();
      expect(body.salesGroup).toBeUndefined();
      expect(body.batches).toEqual([
        {
          identificationCode: "261215tue4361",
          orders: [
            expect.objectContaining({
              _id: String(order._id),
              orderNetPrice: 10,
              orderStatus: "Sent",
            }),
          ],
        },
      ]);
    });

    it("returns 400 for invalid ID format", async () => {
      const app = await getTestApp();

      const response = await injectWithRouteAuth(app, {
        method: "GET",
        url: "/api/v1/salesInstances/invalid-id",
      });

      const body = expectProblem(response, 400, "validation");
      expect(body.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: "salesInstanceId" }),
        ]),
      );
    });

    it("returns 404 for non-existent sales instance", async () => {
      const app = await getTestApp();
      const fakeId = new Types.ObjectId();

      const response = await injectWithRouteAuth(app, {
        method: "GET",
        url: `/api/v1/salesInstances/${fakeId}`,
      });

      const body = expectProblem(response, 404, "not-found");
      expect(body.detail).toBe("SalesLocation not found!");
    });
  });

  describe("POST /api/v1/salesInstances", () => {
    it("returns 401 without authentication", async () => {
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/salesInstances",
        payload: {
          salesPointId: salesPointId.toString(),
          guests: 4,
          businessId: businessId.toString(),
        },
      });

      expect(response.statusCode).toBe(401);
    });

    it("does not treat a soft-deleted sales instance as occupying the sales point", async () => {
      const app = await getTestApp();
      const manager = await User.create({
        personalDetails: {
          email: "opener@test.com",
          password: "hashedpassword",
          firstName: "Open",
          lastName: "Manager",
          phoneNumber: "1234567890",
          birthDate: new Date("1990-01-01"),
          gender: "Man",
          nationality: "USA",
          address: {
            country: "USA",
            state: "CA",
            city: "LA",
            street: "Main St",
            buildingNumber: "123",
            postCode: "90001",
          },
          idNumber: "ID-OPENER",
          idType: "Passport",
          username: "opener",
        },
      });
      await Employee.create({
        businessId,
        userId: manager._id,
        allEmployeeRoles: ["Manager"],
        taxNumber: "EMP-OPENER",
        joinDate: new Date(),
        active: true,
        onDuty: true,
        vacationDaysPerYear: 20,
      });
      const auth = await generateTestToken({
        id: String(manager._id),
        email: "opener@test.com",
        type: "user",
        role: "Manager",
      });

      await SalesInstance.create({
        businessId,
        salesPointId,
        dailyReferenceNumber: 1,
        guests: 2,
        salesInstanceStatus: "Occupied",
        openedAsRole: "employee",
        openedByUserId: manager._id,
        deleted: true,
        deletedAt: new Date(),
      });

      const opened = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/salesInstances",
        headers: testRequestHeaders("POST", auth),
        payload: {
          salesPointId: salesPointId.toString(),
          guests: 2,
          businessId: businessId.toString(),
        },
      });
      expect(opened.statusCode, opened.body).toBe(201);

      await SalesInstance.create({
        businessId,
        salesPointId,
        dailyReferenceNumber: 2,
        guests: 2,
        salesInstanceStatus: "Occupied",
        openedAsRole: "employee",
        openedByUserId: manager._id,
      });

      const blocked = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/salesInstances",
        headers: testRequestHeaders("POST", auth),
        payload: {
          salesPointId: salesPointId.toString(),
          guests: 2,
          businessId: businessId.toString(),
        },
      });
      const body = expectProblem(blocked, 409, "conflict");
      expect(body.detail).toBe(
        "SalesInstance already exists and it is not closed!",
      );
    });
  });



  describe("GET /api/v1/salesInstances/business/:businessId", () => {
    it("lists sales instances by business", async () => {
      const app = await getTestApp();

      await SalesInstance.create({
        businessId,
        salesPointId,
        dailyReferenceNumber: 1,
        guests: 4,
        salesInstanceStatus: "Occupied",
        openedByUserId: userId,
      });

      const response = await injectWithRouteAuth(app, {
        method: "GET",
        url: `/api/v1/salesInstances/business/${businessId}`,
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.length).toBe(1);
    });

    it("returns 400 for invalid businessId", async () => {
      const app = await getTestApp();

      const response = await injectWithRouteAuth(app, {
        method: "GET",
        url: "/api/v1/salesInstances/business/invalid-id",
      });

      const body = expectProblem(response, 400, "validation");
      expect(body.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: "businessId" })]),
      );
    });

    it("returns 404 when business has no sales instances", async () => {
      const app = await getTestApp();
      const emptyBusinessId = new Types.ObjectId();

      const response = await injectWithRouteAuth(app, {
        method: "GET",
        url: `/api/v1/salesInstances/business/${emptyBusinessId}`,
      });

      const body = expectProblem(response, 404, "not-found");
      expect(body.detail).toBe("No salesInstances found!");
    });
  });

  describe("GET /api/v1/salesInstances/user/:userId", () => {
    it("lists sales instances by user", async () => {
      const app = await getTestApp();

      await SalesInstance.create({
        businessId,
        salesPointId,
        dailyReferenceNumber: 1,
        guests: 4,
        salesInstanceStatus: "Occupied",
        openedByUserId: userId,
      });

      const response = await injectWithRouteAuth(app, {
        method: "GET",
        url: `/api/v1/salesInstances/user/${userId}`,
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.length).toBe(1);
    });

    it("returns 400 for invalid userId", async () => {
      const app = await getTestApp();

      const response = await injectWithRouteAuth(app, {
        method: "GET",
        url: "/api/v1/salesInstances/user/invalid-id",
      });

      const body = expectProblem(response, 400, "validation");
      expect(body.errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: "userId" })]),
      );
    });

    it("returns 404 when user has no sales instances", async () => {
      const app = await getTestApp();
      const emptyUserId = new Types.ObjectId();

      const response = await injectWithRouteAuth(app, {
        method: "GET",
        url: `/api/v1/salesInstances/user/${emptyUserId}`,
      });

      const body = expectProblem(response, 404, "not-found");
      expect(body.detail).toBe("No salesInstances found!");
    });
  });

  describe("PATCH /api/v1/salesInstances/:salesInstanceId/transferSalesPoint", () => {
    it("returns 401 without authentication", async () => {
      const app = await getTestApp();
      const fakeId = new Types.ObjectId();

      const response = await app.inject({
        method: "PATCH",
        url: `/api/v1/salesInstances/${fakeId}/transferSalesPoint`,
        payload: { salesPointId: salesPointId.toString() },
      });

      expect(response.statusCode).toBe(401);
    });
  });

  describe("POST /api/v1/salesInstances/delivery", () => {
    it("returns 401 without authentication", async () => {
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/salesInstances/delivery",
        payload: {
          businessId: businessId.toString(),
          ordersArr: [],
          paymentMethodArr: [],
        },
      });

      expect(response.statusCode).toBe(401);
    });

    it("returns the existing sitting when the same payment id is repeated, including after soft delete", async () => {
      const app = await getTestApp();
      const token = await generateTestToken({
        id: String(userId),
        email: "user@test.com",
        type: "user",
        role: "Customer",
      });
      const paymentId = "pay-delivery-retry";
      const attemptIdentity = paymentAttemptIdentity({
        callerId: String(userId),
        method: "POST",
        route: "/api/v1/salesInstances/delivery",
        idempotencyKey: paymentId,
      });
      const sitting = await SalesInstance.create({
        businessId,
        salesPointId,
        dailyReferenceNumber: 4,
        guests: 1,
        salesInstanceStatus: "Closed",
        openedAsRole: "customer",
        openedByUserId: userId,
        paymentId: attemptIdentity,
        deleted: true,
        deletedAt: new Date(),
      });

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/salesInstances/delivery",
        headers: testRequestHeaders("POST", token, paymentId),
        payload: paymentRetryBody(businessId),
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toContain("application/json");
      expect(response.json()).toEqual({
        message: "Delivery order already processed for this payment.",
        salesInstanceId: String(sitting._id),
      });
      expect(
        await SalesInstance.collection.countDocuments({
          paymentId: attemptIdentity,
        }),
      ).toBe(1);
    });

    it("returns the batch identification code and paid order set when delivery payment is repeated", async () => {
      const app = await getTestApp();
      const token = await generateTestToken({
        id: String(userId),
        email: "user@test.com",
        type: "user",
        role: "Customer",
      });
      const paymentId = "pay-delivery-batch";
      const { sitting, order } = await closedCustomerSittingWithPaidOrder({
        businessId,
        salesPointId,
        userId,
        paymentId: paymentAttemptIdentity({
          callerId: String(userId),
          method: "POST",
          route: "/api/v1/salesInstances/delivery",
          idempotencyKey: paymentId,
        }),
        dailyReferenceNumber: 6,
        identificationCode: "261215tue1001",
        goodName: "Delivery pie",
        sentAt: new Date("2026-12-15T18:00:00.000Z"),
      });

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/salesInstances/delivery",
        headers: testRequestHeaders("POST", token, paymentId),
        payload: paymentRetryBody(businessId),
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toContain("application/json");
      expect(response.json()).toEqual({
        message: "Delivery order already processed for this payment.",
        salesInstanceId: String(sitting._id),
        identificationCode: "261215tue1001",
        orderIds: [String(order._id)],
      });
    });
  });

  describe("POST /api/v1/salesInstances/selfOrderingLocation/:id", () => {
    it("returns the existing sitting when the same payment id is repeated, including after soft delete", async () => {
      const app = await getTestApp();
      const token = await generateTestToken({
        id: String(userId),
        email: "user@test.com",
        type: "user",
        role: "Customer",
      });
      const paymentId = "pay-self-retry";
      const attemptIdentity = paymentAttemptIdentity({
        callerId: String(userId),
        method: "POST",
        route:
          "/api/v1/salesInstances/selfOrderingLocation/:selfOrderingLocationId",
        idempotencyKey: paymentId,
      });
      const sitting = await SalesInstance.create({
        businessId,
        salesPointId,
        dailyReferenceNumber: 5,
        guests: 1,
        salesInstanceStatus: "Closed",
        openedAsRole: "customer",
        openedByUserId: userId,
        paymentId: attemptIdentity,
        deleted: true,
        deletedAt: new Date(),
      });

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: `/api/v1/salesInstances/selfOrderingLocation/${salesPointId}`,
        headers: testRequestHeaders("POST", token, paymentId),
        payload: paymentRetryBody(businessId),
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toContain("application/json");
      expect(response.json()).toEqual({
        message: "Self-order already processed for this payment.",
        salesInstanceId: String(sitting._id),
      });
      expect(
        await SalesInstance.collection.countDocuments({
          paymentId: attemptIdentity,
        }),
      ).toBe(1);
    });

    it("returns the batch identification code and paid order set when self-order payment is repeated", async () => {
      const app = await getTestApp();
      const token = await generateTestToken({
        id: String(userId),
        email: "user@test.com",
        type: "user",
        role: "Customer",
      });
      const paymentId = "pay-self-batch";
      const { sitting, order } = await closedCustomerSittingWithPaidOrder({
        businessId,
        salesPointId,
        userId,
        paymentId: paymentAttemptIdentity({
          callerId: String(userId),
          method: "POST",
          route:
            "/api/v1/salesInstances/selfOrderingLocation/:selfOrderingLocationId",
          idempotencyKey: paymentId,
        }),
        dailyReferenceNumber: 7,
        identificationCode: "261215tue2002",
        goodName: "Self pie",
        sentAt: new Date("2026-12-15T19:00:00.000Z"),
      });

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: `/api/v1/salesInstances/selfOrderingLocation/${salesPointId}`,
        headers: testRequestHeaders("POST", token, paymentId),
        payload: paymentRetryBody(businessId),
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toContain("application/json");
      expect(response.json()).toEqual({
        message: "Self-order already processed for this payment.",
        salesInstanceId: String(sitting._id),
        identificationCode: "261215tue2002",
        orderIds: [String(order._id)],
      });
    });
  });
});

async function closedCustomerSittingWithPaidOrder(params: {
  businessId: Types.ObjectId;
  salesPointId: Types.ObjectId;
  userId: Types.ObjectId;
  paymentId: string;
  dailyReferenceNumber: number;
  identificationCode: string;
  goodName: string;
  sentAt: Date;
}) {
  const sitting = await SalesInstance.create({
    businessId: params.businessId,
    salesPointId: params.salesPointId,
    dailyReferenceNumber: params.dailyReferenceNumber,
    guests: 1,
    salesInstanceStatus: "Closed",
    openedAsRole: "customer",
    openedByUserId: params.userId,
    paymentId: params.paymentId,
  });
  const good = await BusinessGood.create({
    businessId: params.businessId,
    name: params.goodName,
    keyword: `${params.paymentId}-good`,
    mainCategory: "Food",
    sellingPrice: 10,
    costPrice: 3,
  });
  const batch = await createTestBatch({
    identificationCode: params.identificationCode,
    businessId: params.businessId,
    salesInstanceId: sitting._id,
    sentAsRole: "customer",
    sentByUserId: params.userId,
    sentAt: params.sentAt,
  });
  const order = await Order.create({
    businessId: params.businessId,
    businessGoodId: good._id,
    salesInstanceId: sitting._id,
    batchId: batch._id,
    dailyReferenceNumber: params.dailyReferenceNumber,
    billingStatus: "Paid",
    orderStatus: "Sent",
    orderGrossPrice: 10,
    orderNetPrice: 10,
    orderCostPrice: 3,
  });
  return { sitting, order };
}

function paymentRetryBody(businessId: Types.ObjectId) {
  return {
    businessId: businessId.toString(),
    ordersArr: [
      {
        businessGoodId: new Types.ObjectId().toString(),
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
}
