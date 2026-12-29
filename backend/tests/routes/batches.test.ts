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
import { testRequestHeaders } from "../helpers/idempotency.ts";
import {
  createBatchSendContext,
  createTestBusiness,
  createTestEmployeeMembership,
  plainOrderComponents,
  type BatchSendDraft,
} from "../helpers/fixtures.ts";
import { IDENTIFICATION_CODE_PATTERN } from "../../src/orders/identificationCode.ts";
import AttemptIdempotency from "../../src/models/attemptIdempotency.ts";
import Batch from "../../src/models/batch.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import Order from "../../src/models/order.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import User from "../../src/models/user.ts";

vi.mock("../../src/inventories/updateDynamicCountSupplierGood.ts", () => ({
  default: vi.fn(async () => true as const),
}));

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

describe("Batches Routes", () => {
  let businessId: Types.ObjectId;
  let mainGoodId: Types.ObjectId;
  let salesInstanceId: Types.ObjectId;
  let employeeUserId: Types.ObjectId;
  let employeeAuth: string;
  let createDraft: (
    overrides?: Record<string, unknown>,
  ) => Promise<BatchSendDraft>;

  const sendBody = (orderIds: string[], extra: Record<string, unknown> = {}) => ({
    orderIds,
    ...extra,
  });

  const keyedHeaders = (
    authorization = employeeAuth,
    idempotencyKey?: string,
  ) => testRequestHeaders("POST", authorization, idempotencyKey);

  beforeEach(async () => {
    const ctx = await createBatchSendContext();
    businessId = ctx.businessId;
    mainGoodId = ctx.businessGoodId;
    salesInstanceId = ctx.salesInstanceId;
    createDraft = ctx.createDraft;

    const employeeUser = await User.create({
      personalDetails: {
        email: `employee-${Date.now()}@test.com`,
        password: "hashedpassword",
        firstName: "Test",
        lastName: "Employee",
      },
    });
    employeeUserId = employeeUser._id;

    await createTestEmployeeMembership({
      businessId,
      userId: employeeUserId,
      roles: ["Waiter"],
      onDuty: true,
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

    it("requires an Idempotency-Key header on Send", async () => {
      const app = await getTestApp();
      const draft = await createDraft();

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: { authorization: employeeAuth },
        payload: sendBody([String(draft._id)]),
      });

      expectProblem(response, 400, "bad-request");
      const stored = await Order.findById(draft._id).lean();
      expect(stored?.orderStatus).toBe("Draft");
      expect(await Batch.countDocuments({ businessId })).toBe(0);
    });

    it("replays the original batch after a lost first Send reply without a second kitchen ticket", async () => {
      const app = await getTestApp();
      const first = await createDraft();
      const second = await createDraft();
      const key = "send-retry-once";
      const headers = keyedHeaders(employeeAuth, key);
      const payload = sendBody([String(first._id), String(second._id)]);

      const lost = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: { ...headers, "x-test-fail-response": "1" },
        payload,
      });
      expect(lost.statusCode, lost.body).toBe(500);
      expect(await Batch.countDocuments({ salesInstanceId })).toBe(1);
      expect(await Batch.countDocuments({ businessId })).toBe(1);

      const retry = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers,
        payload,
      });

      expect(retry.statusCode, retry.body).toBe(201);
      expect(retry.headers["idempotency-key"]).toBe(key);
      expect(retry.json().batch).toBeTruthy();
      expect(await Batch.countDocuments({ salesInstanceId })).toBe(1);
      expect(
        await Batch.countDocuments({ businessId }),
      ).toBe(1);
    });

    it("replays a completed Send refusal on same-key retry and allows a new attempt", async () => {
      const app = await getTestApp();
      const draft = await createDraft({ orderNetPrice: 5 });
      const key = "send-refused-once";
      const payload = sendBody([String(draft._id)]);

      const refused = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: keyedHeaders(employeeAuth, key),
        payload,
      });
      expectProblem(refused, 400, "bad-request");

      await Order.findByIdAndUpdate(draft._id, { orderNetPrice: 12.99 });
      const replayed = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: keyedHeaders(employeeAuth, key),
        payload,
      });
      expect(replayed.statusCode).toBe(400);
      expect(replayed.json()).toEqual(refused.json());
      expect(await Batch.countDocuments({ businessId })).toBe(0);

      const newAttempt = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: keyedHeaders(employeeAuth, "send-after-refusal"),
        payload,
      });
      expect(newAttempt.statusCode, newAttempt.body).toBe(201);
      expect(await Batch.countDocuments({ businessId })).toBe(1);
    });

    it("rejects a same-key Send with a different payload", async () => {
      const app = await getTestApp();
      const first = await createDraft();
      const second = await createDraft();
      const headers = keyedHeaders(employeeAuth, "send-different-payload");

      const original = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers,
        payload: sendBody([String(first._id)]),
      });
      expect(original.statusCode, original.body).toBe(201);

      const different = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers,
        payload: sendBody([String(second._id)]),
      });

      expectProblem(different, 409, "conflict");
      expect((await Order.findById(second._id).lean())?.orderStatus).toBe(
        "Draft",
      );
      expect(await Batch.countDocuments({ businessId })).toBe(1);
    });

    it("rejects an in-flight duplicate same-key Send with 409 and creates no second batch", async () => {
      const app = await getTestApp();
      const draft = await createDraft();
      const key = "send-in-flight-duplicate";
      const headers = keyedHeaders(employeeAuth, key);
      const payload = sendBody([String(draft._id)]);

      const original = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers,
        payload,
      });
      expect(original.statusCode, original.body).toBe(201);

      await AttemptIdempotency.updateOne(
        { key },
        {
          $set: { state: "pending" },
          $unset: {
            responseStatus: 1,
            responseBody: 1,
            responseContentType: 1,
          },
        },
      );
      const duplicate = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers,
        payload,
      });

      expectProblem(duplicate, 409, "idempotency-in-progress");
      expect(await Batch.countDocuments({ businessId })).toBe(1);
    });

    it("refuses a new attempt to send already-sent lines as a lifecycle conflict", async () => {
      const app = await getTestApp();
      const draft = await createDraft();
      const payload = sendBody([String(draft._id)]);

      const original = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: keyedHeaders(employeeAuth, "send-first-attempt"),
        payload,
      });
      expect(original.statusCode, original.body).toBe(201);

      const newAttempt = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: keyedHeaders(employeeAuth, "send-second-attempt"),
        payload,
      });

      const body = expectProblem(newAttempt, 409, "conflict");
      expect(body.detail).toBe("Only draft orders can be sent!");
      expect(await Batch.countDocuments({ businessId })).toBe(1);
    });

    it("sends a batch and returns the server-issued code and Sent orders", async () => {
      const app = await getTestApp();
      const first = await createDraft();
      const second = await createDraft();

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: keyedHeaders(),
        payload: sendBody([String(first._id), String(second._id)]),
      });

      expect(response.statusCode, response.body).toBe(201);
      expect(response.headers["content-type"]).toContain("application/json");
      const body = response.json();

      expect(body.batch.identificationCode).toMatch(IDENTIFICATION_CODE_PATTERN);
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
        headers: keyedHeaders(),
        payload: sendBody([String(draft._id)]),
      });
      expect(response.statusCode).toBe(201);

      const stored = await Order.findById(draft._id).lean();
      expect(stored?.orderStatus).toBe("Sent");
      expect(stored?.batchId).toBeDefined();
      expect(stored?.orderNetPrice).toBe(12.99);
      expect(stored?.orderCostPrice).toBe(4);
    });

    it("freezes one component per main-good/add-on occurrence at send", async () => {
      const app = await getTestApp();
      await BusinessGood.findByIdAndUpdate(mainGoodId, {
        taxCategory: "Food",
      });
      const addOn = await BusinessGood.create({
        businessId,
        name: `Extra shot ${new Types.ObjectId()}`,
        keyword: "extra",
        mainCategory: "Beverage",
        taxCategory: "Alcoholic drinks",
        addOn: true,
        sellingPrice: 2.5,
        costPrice: 1,
      });
      const draft = await createDraft({
        businessGoodId: mainGoodId,
        addOns: [addOn._id, addOn._id],
        orderGrossPrice: 17.99,
        orderNetPrice: 17.99,
        orderCostPrice: 6,
      });

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: keyedHeaders(),
        payload: sendBody([String(draft._id)]),
      });
      expect(response.statusCode, response.body).toBe(201);

      const expected = [
        { businessGoodId: String(mainGoodId), sellingPrice: 12.99, taxCategory: "Food" },
        { businessGoodId: String(addOn._id), sellingPrice: 2.5, taxCategory: "Alcoholic drinks" },
        { businessGoodId: String(addOn._id), sellingPrice: 2.5, taxCategory: "Alcoholic drinks" },
      ];
      const stored = await Order.findById(draft._id).lean();
      expect(plainOrderComponents(stored?.components)).toEqual(expected);

      // Later catalogue edits never rewrite the sent order's components.
      await BusinessGood.findByIdAndUpdate(mainGoodId, {
        sellingPrice: 99,
        taxCategory: "Merchandise",
      });
      await BusinessGood.findByIdAndUpdate(addOn._id, {
        sellingPrice: 88,
        taxCategory: "Food",
      });
      const afterEdit = await Order.findById(draft._id).lean();
      expect(plainOrderComponents(afterEdit?.components)).toEqual(expected);
    });

    it("refuses the send when a catalogue price changed since the draft was priced", async () => {
      const app = await getTestApp();
      const draft = await createDraft();
      await BusinessGood.findByIdAndUpdate(mainGoodId, { sellingPrice: 15 });

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: keyedHeaders(),
        payload: sendBody([String(draft._id)]),
      });

      expectProblem(response, 400, "bad-request");
      const stored = await Order.findById(draft._id).lean();
      expect(stored?.orderStatus).toBe("Draft");
      expect(stored?.components).toBeUndefined();
      expect(
        await Batch.countDocuments({ salesInstanceId }),
      ).toBe(0);
    });

    it("still sends while the tab is in Bill", async () => {
      const app = await getTestApp();
      const draft = await createDraft();
      await SalesInstance.findByIdAndUpdate(salesInstanceId, {
        salesInstanceStatus: "Bill",
      });

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: keyedHeaders(),
        payload: sendBody([String(draft._id)]),
      });

      expect(response.statusCode, response.body).toBe(201);
    });

    it("refuses to send into a Closed tab", async () => {
      const app = await getTestApp();
      const draft = await createDraft();
      await SalesInstance.findByIdAndUpdate(salesInstanceId, {
        salesInstanceStatus: "Closed",
      });

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: keyedHeaders(),
        payload: sendBody([String(draft._id)]),
      });

      expectProblem(response, 400, "bad-request");
      const stored = await Order.findById(draft._id).lean();
      expect(stored?.orderStatus).toBe("Draft");
      expect(await Batch.countDocuments({ salesInstanceId })).toBe(0);
    });

    it("returns a validation problem for a missing or empty orderIds array", async () => {
      const app = await getTestApp();

      const empty = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: keyedHeaders(),
        payload: { orderIds: [] },
      });
      const missing = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: keyedHeaders(),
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
        headers: keyedHeaders(),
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
          headers: keyedHeaders(),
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
        headers: keyedHeaders(),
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
        headers: keyedHeaders(),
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
        headers: keyedHeaders(),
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
        headers: keyedHeaders(),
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
        headers: { "Idempotency-Key": new Types.ObjectId().toString() },
        payload: sendBody([String(draft._id)]),
      });

      expectProblem(response, 403, "forbidden");
      expect(await Batch.countDocuments({ businessId })).toBe(0);
    });
  });

  describe("POST /api/v1/batches/:batchId/advance", () => {
    const advance = async (
      app: Awaited<ReturnType<typeof getTestApp>>,
      batchId: string,
      payload: Record<string, unknown>,
      authorization = employeeAuth,
      idempotencyKey?: string,
    ) =>
      injectWithRouteAuth(app, {
        method: "POST",
        url: `/api/v1/batches/${batchId}/advance`,
        headers: keyedHeaders(authorization, idempotencyKey),
        payload,
      });

    const sendOne = async (app: Awaited<ReturnType<typeof getTestApp>>) => {
      const draft = await createDraft();
      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches",
        headers: keyedHeaders(),
        payload: sendBody([String(draft._id)]),
      });
      expect(response.statusCode, response.body).toBe(201);
      return { draft, body: response.json() };
    };

    it("advances the slice Sent → Preparing → Ready → Delivered", async () => {
      const app = await getTestApp();
      const { draft, body: sent } = await sendOne(app);
      const batchId = String(sent.batch._id);

      for (const to of ["Preparing", "Ready", "Delivered"] as const) {
        const response = await advance(app, batchId, { to });
        expect(response.statusCode, response.body).toBe(200);
        expect(String(response.headers["content-type"])).toContain(
          "application/json",
        );
        const body = response.json();
        expect(body.batch.slices).toHaveLength(1);
        expect(body.batch.slices[0].fulfilmentStatus).toBe(to);
        expect(body.batch.slices[0].setAt).toBeTruthy();
      }

      const stored = await Batch.findById(batchId).lean();
      expect(stored?.slices[0].fulfilmentStatus).toBe("Delivered");

      const order = await Order.findById(draft._id).lean();
      expect(order?.orderStatus).toBe("Sent");
      expect(order).not.toHaveProperty("fulfilmentStatus");
    });

    it("requires an Idempotency-Key header on fulfilment advance", async () => {
      const app = await getTestApp();
      const { body: sent } = await sendOne(app);
      const batchId = String(sent.batch._id);

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: `/api/v1/batches/${batchId}/advance`,
        headers: { authorization: employeeAuth },
        payload: { to: "Preparing" },
      });

      expectProblem(response, 400, "bad-request");
      expect(
        (await Batch.findById(batchId).lean())?.slices[0].fulfilmentStatus,
      ).toBe("Sent");
    });

    it("replays the same status on a same-key fulfilment advance retry", async () => {
      const app = await getTestApp();
      const { body: sent } = await sendOne(app);
      const batchId = String(sent.batch._id);
      const key = "advance-retry-once";

      const first = await advance(
        app,
        batchId,
        { to: "Preparing" },
        employeeAuth,
        key,
      );
      expect(first.statusCode, first.body).toBe(200);
      expect(first.headers["idempotency-key"]).toBe(key);

      const retry = await advance(
        app,
        batchId,
        { to: "Preparing" },
        employeeAuth,
        key,
      );

      expect(retry.statusCode, retry.body).toBe(200);
      expect(retry.headers["idempotency-key"]).toBe(key);
      expect(retry.json()).toEqual(first.json());
      const stored = await Batch.findById(batchId).lean();
      expect(stored?.slices[0].fulfilmentStatus).toBe("Preparing");
    });

    it("rejects an in-flight duplicate same-key fulfilment advance with 409", async () => {
      const app = await getTestApp();
      const { body: sent } = await sendOne(app);
      const batchId = String(sent.batch._id);
      const key = "advance-in-flight-duplicate";

      const first = await advance(
        app,
        batchId,
        { to: "Preparing" },
        employeeAuth,
        key,
      );
      expect(first.statusCode, first.body).toBe(200);

      await AttemptIdempotency.updateOne(
        { key },
        {
          $set: { state: "pending" },
          $unset: {
            responseStatus: 1,
            responseBody: 1,
            responseContentType: 1,
          },
        },
      );
      const duplicate = await advance(
        app,
        batchId,
        { to: "Preparing" },
        employeeAuth,
        key,
      );

      expectProblem(duplicate, 409, "idempotency-in-progress");
      expect(
        (await Batch.findById(batchId).lean())?.slices[0].fulfilmentStatus,
      ).toBe("Preparing");
    });

    it("rejects a same-key fulfilment advance with a different target", async () => {
      const app = await getTestApp();
      const { body: sent } = await sendOne(app);
      const batchId = String(sent.batch._id);
      const key = "advance-different-payload";

      const preparing = await advance(
        app,
        batchId,
        { to: "Preparing" },
        employeeAuth,
        key,
      );
      expect(preparing.statusCode, preparing.body).toBe(200);

      const ready = await advance(
        app,
        batchId,
        { to: "Ready" },
        employeeAuth,
        key,
      );

      expectProblem(ready, 409, "conflict");
      expect(
        (await Batch.findById(batchId).lean())?.slices[0].fulfilmentStatus,
      ).toBe("Preparing");
    });

    it("refuses a backward transition and leaves the slice where it is", async () => {
      const app = await getTestApp();
      const { body: sent } = await sendOne(app);
      const batchId = String(sent.batch._id);

      const preparing = await advance(app, batchId, { to: "Preparing" });
      expect(preparing.statusCode).toBe(200);
      const ready = await advance(app, batchId, { to: "Ready" });
      expect(ready.statusCode).toBe(200);

      const backward = await advance(app, batchId, { to: "Preparing" });
      const body = expectProblem(backward, 409, "conflict");
      expect(body.detail).toBe(
        "Fulfilment status can only advance to the next status",
      );

      const stored = await Batch.findById(batchId).lean();
      expect(stored?.slices[0].fulfilmentStatus).toBe("Ready");
    });

    it("refuses a skip and a further advance once the slice is Delivered", async () => {
      const app = await getTestApp();
      const { body: sent } = await sendOne(app);
      const batchId = String(sent.batch._id);

      const skip = await advance(app, batchId, { to: "Ready" });
      expectProblem(skip, 409, "conflict");
      expect((await Batch.findById(batchId).lean())?.slices[0].fulfilmentStatus).toBe(
        "Sent",
      );

      for (const to of ["Preparing", "Ready", "Delivered"] as const) {
        expect((await advance(app, batchId, { to })).statusCode).toBe(200);
      }

      const again = await advance(app, batchId, { to: "Delivered" });
      expectProblem(again, 409, "conflict");
      expect(
        (await Batch.findById(batchId).lean())?.slices[0].fulfilmentStatus,
      ).toBe("Delivered");
    });

    it("rejects a client-supplied fulfilment status", async () => {
      const app = await getTestApp();
      const { body: sent } = await sendOne(app);
      const batchId = String(sent.batch._id);

      const supplied = await advance(app, batchId, {
        to: "Preparing",
        fulfilmentStatus: "Delivered",
      });
      expectProblem(supplied, 400, "validation");

      const onlyStatus = await advance(app, batchId, {
        fulfilmentStatus: "Preparing",
      });
      expectProblem(onlyStatus, 400, "validation");

      const stored = await Batch.findById(batchId).lean();
      expect(stored?.slices[0].fulfilmentStatus).toBe("Sent");
    });

    it("returns 401 without authentication", async () => {
      const app = await getTestApp();
      const { body: sent } = await sendOne(app);

      const response = await app.inject({
        method: "POST",
        url: `/api/v1/batches/${sent.batch._id}/advance`,
        payload: { to: "Preparing" },
      });

      expect(response.statusCode).toBe(401);
    });

    it("refuses a customer with no membership at the business", async () => {
      const app = await getTestApp();
      const { body: sent } = await sendOne(app);

      const response = await injectWithRouteAuth(app, {
        method: "POST",
        url: `/api/v1/batches/${sent.batch._id}/advance`,
        headers: { "Idempotency-Key": new Types.ObjectId().toString() },
        payload: { to: "Preparing" },
      });

      expectProblem(response, 403, "forbidden");
      const stored = await Batch.findById(sent.batch._id).lean();
      expect(stored?.slices[0].fulfilmentStatus).toBe("Sent");
    });

    it("refuses an employee of another business", async () => {
      const app = await getTestApp();
      const { body: sent } = await sendOne(app);

      const unique = new Types.ObjectId().toString();
      const other = await createTestBusiness({
        tradeName: `Other-${unique}`,
        legalName: `Other LLC ${unique}`,
        email: `other-${unique}@restaurant.com`,
        phoneNumber: "1234567890",
        taxNumber: `TAX-O-${unique}`,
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
      const otherUser = await User.create({
        personalDetails: {
          email: `other-${unique}@test.com`,
          password: "hashedpassword",
          firstName: "Other",
          lastName: "Employee",
        },
      });
      await createTestEmployeeMembership({
        businessId: other._id,
        userId: otherUser._id,
        roles: ["Waiter"],
        onDuty: true,
      });
      const otherAuth = await generateTestToken({
        id: String(otherUser._id),
        email: otherUser.personalDetails.email,
        type: "user",
        role: "Waiter",
      });

      const response = await advance(
        app,
        String(sent.batch._id),
        { to: "Preparing" },
        otherAuth,
      );

      expectProblem(response, 403, "forbidden");
      const stored = await Batch.findById(sent.batch._id).lean();
      expect(stored?.slices[0].fulfilmentStatus).toBe("Sent");
    });

    it("returns a validation problem for a bad id or a bad target", async () => {
      const app = await getTestApp();
      const { body: sent } = await sendOne(app);

      const badId = await injectWithRouteAuth(app, {
        method: "POST",
        url: "/api/v1/batches/not-an-id/advance",
        headers: keyedHeaders(),
        payload: { to: "Preparing" },
      });
      const badTarget = await advance(app, String(sent.batch._id), {
        to: "Sent",
      });
      const missingTarget = await advance(app, String(sent.batch._id), {});

      expectProblem(badId, 400, "validation");
      expectProblem(badTarget, 400, "validation");
      expectProblem(missingTarget, 400, "validation");
    });

    it("returns a not-found problem when the batch does not exist", async () => {
      const app = await getTestApp();

      const response = await advance(app, new Types.ObjectId().toString(), {
        to: "Preparing",
      });

      const body = expectProblem(response, 404, "not-found");
      expect(body.detail).toBe("Batch not found!");
    });
  });
});
