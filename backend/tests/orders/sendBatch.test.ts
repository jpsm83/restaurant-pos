/**
 * sendBatch service tests — the send transaction's observable behaviour.
 *
 * Asserts stock moves exactly once, the identification code is server-issued,
 * unique within the business and redrawn on collision, orders become `Sent`
 * with the matched price/cost frozen, and a price mismatch refuses the send.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import mongoose, { Types } from "mongoose";

import sendBatch from "../../src/orders/sendBatch.ts";
import {
  generateIdentificationCode,
  IDENTIFICATION_CODE_PATTERN,
} from "../../src/orders/identificationCode.ts";
import Batch from "../../src/models/batch.ts";
import Order from "../../src/models/order.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import SalesPoint from "../../src/models/salesPoint.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import { createTestBusiness } from "../helpers/fixtures.ts";

vi.mock("../../src/inventories/updateDynamicCountSupplierGood.ts", () => ({
  default: vi.fn(async () => true as const),
}));
import updateDynamicCountSupplierGood from "../../src/inventories/updateDynamicCountSupplierGood.ts";

const stockMoveMock = vi.mocked(updateDynamicCountSupplierGood);

const mockRandomSequence = (values: number[]): (() => number) => {
  let index = 0;
  return () => values[index++ % values.length];
};

describe("sendBatch", () => {
  let businessId: Types.ObjectId;
  let salesInstanceId: Types.ObjectId;
  let businessGoodId: Types.ObjectId;
  let addOnId: Types.ObjectId;
  let sentByUserId: Types.ObjectId;

  beforeEach(async () => {
    stockMoveMock.mockClear();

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

    const good = await BusinessGood.create({
      businessId,
      name: "Burger",
      keyword: "burger",
      mainCategory: "Food",
      onMenu: true,
      available: true,
      sellingPrice: 12.99,
      costPrice: 4,
    });
    businessGoodId = good._id;

    const addOn = await BusinessGood.create({
      businessId,
      name: "Extra Cheese",
      keyword: "cheese",
      mainCategory: "Food",
      onMenu: true,
      available: true,
      sellingPrice: 1.5,
      costPrice: 0.5,
    });
    addOnId = addOn._id;

    sentByUserId = new Types.ObjectId();
  });

  const createDraft = (overrides: Partial<Record<string, unknown>> = {}) =>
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

  const run = async (
    orderIds: Types.ObjectId[],
    extra: Partial<{
      now: Date;
      random: () => number;
    }> = {},
  ) => {
    const session = await mongoose.startSession();
    try {
      return await sendBatch({
        orderIds,
        businessId,
        sentByUserId,
        session,
        ...extra,
      });
    } finally {
      session.endSession();
    }
  };

  it("moves stock exactly once for the whole batch", async () => {
    const draft = await createDraft({ addOns: [addOnId] });

    const result = await run([draft._id]);

    expect(result.ok).toBe(true);
    expect(stockMoveMock).toHaveBeenCalledTimes(1);
    const [goodsIds, direction] = stockMoveMock.mock.calls[0];
    expect(direction).toBe("remove");
    const ids = (goodsIds as Types.ObjectId[]).map(String).sort();
    expect(ids).toEqual([String(businessGoodId), String(addOnId)].sort());
  });

  it("issues a server-owned identification code and marks every order Sent", async () => {
    const first = await createDraft();
    const second = await createDraft();

    const result = await run([first._id, second._id]);

    if (!result.ok) throw new Error("send should succeed");
    expect(result.batch.identificationCode).toMatch(IDENTIFICATION_CODE_PATTERN);
    expect(result.batch.slices).toHaveLength(1);
    expect(result.batch.slices[0].fulfilmentStatus).toBe("Sent");
    expect(result.batch.sentAsRole).toBe("employee");

    const orders = await Order.find({ _id: { $in: [first._id, second._id] } })
      .select("orderStatus batchId")
      .lean();
    expect(orders).toHaveLength(2);
    for (const order of orders) {
      expect(order.orderStatus).toBe("Sent");
      expect(String(order.batchId)).toBe(String(result.batch._id));
    }
  });

  it("freezes the matched price and cost on the order", async () => {
    const draft = await createDraft({ orderGrossPrice: 12.99, orderNetPrice: 12.99, orderCostPrice: 4 });

    const result = await run([draft._id]);
    if (!result.ok) throw new Error("send should succeed");

    const stored = await Order.findById(draft._id).lean();
    expect(stored?.orderGrossPrice).toBe(12.99);
    expect(stored?.orderNetPrice).toBe(12.99);
    expect(stored?.orderCostPrice).toBe(4);
    expect(stored?.orderStatus).toBe("Sent");
  });

  it("refuses a send when the client price does not match the server recomputation", async () => {
    const draft = await createDraft({ orderGrossPrice: 12.99, orderNetPrice: 5 });

    const result = await run([draft._id]);

    expect(result).toEqual({
      ok: false,
      reason: "invalid",
      detail: "Order price or promotion does not match server calculation",
    });
    expect(stockMoveMock).not.toHaveBeenCalled();
    expect(await Batch.countDocuments({ businessId })).toBe(0);
    const stored = await Order.findById(draft._id).lean();
    expect(stored?.orderStatus).toBe("Draft");
  });

  it("refuses a send containing a non-draft order", async () => {
    const draft = await createDraft();
    const sent = await createDraft({ orderStatus: "Sent" });

    const result = await run([draft._id, sent._id]);

    expect(result).toEqual({ ok: false, reason: "not_draft" });
  });

  it("refuses a send when one order is missing", async () => {
    const draft = await createDraft();

    const result = await run([draft._id, new Types.ObjectId()]);

    expect(result).toEqual({ ok: false, reason: "not_found" });
  });

  it("refuses a send spanning more than one tab", async () => {
    const draft = await createDraft();
    const otherInstance = await SalesInstance.create({
      businessId,
      salesPointId: new Types.ObjectId(),
      dailyReferenceNumber: 1,
      guests: 2,
      salesInstanceStatus: "Occupied",
    });
    const otherDraft = await createDraft({ salesInstanceId: otherInstance._id });

    const result = await run([draft._id, otherDraft._id]);

    expect(result).toEqual({
      ok: false,
      reason: "invalid",
      detail: "All orders must be on the same tab",
    });
  });

  it("issues a unique code within the business and redraws on collision", async () => {
    const now = new Date("2026-12-13T10:00:00.000Z");
    const collidingCode = generateIdentificationCode(now, () => 0.5);
    await Batch.create({
      identificationCode: collidingCode,
      businessId,
      salesInstanceId,
      slices: [{ fulfilmentStatus: "Sent", setAt: now }],
    });

    const draft = await createDraft();
    const result = await run([draft._id], {
      now,
      random: mockRandomSequence([0.5, 0.6]),
    });

    if (!result.ok) throw new Error("send should succeed after a redraw");
    expect(result.batch.identificationCode).not.toBe(collidingCode);
    expect(result.batch.identificationCode).toBe(
      generateIdentificationCode(now, () => 0.6),
    );
  });
});
