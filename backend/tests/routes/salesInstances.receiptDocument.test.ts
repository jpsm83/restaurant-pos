/**
 * Receipt issuance at settlement — immutable snapshots, numbering, tender and
 * tax content, reprint reads, and RFC 9457 refusals.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import mongoose, { Types } from "mongoose";
import QRCode from "qrcode";

import { generateTestToken, getTestApp } from "../setup.ts";
import { isProblemDetails } from "../helpers/problemDetails.ts";
import {
  createTestBatch,
  createTestBusiness,
  createTestOwnerCompany,
} from "../helpers/fixtures.ts";
import Business from "../../src/models/business.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import Company from "../../src/models/company.ts";
import CustomerDocument from "../../src/models/customerDocument.ts";
import DocumentSequence from "../../src/models/documentSequence.ts";
import Employee from "../../src/models/employee.ts";
import Order from "../../src/models/order.ts";
import Payment from "../../src/models/payment.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import SalesPoint from "../../src/models/salesPoint.ts";
import User from "../../src/models/user.ts";
import { allocateDocumentNumber } from "../../src/documents/documentSequence.ts";
import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";

const originalAppBaseUrl = process.env.APP_BASE_URL;

const validAddress = {
  country: "USA",
  state: "CA",
  city: "Los Angeles",
  street: "Main St",
  buildingNumber: "123",
  postCode: "90001",
};

type TestActor = { userId: Types.ObjectId; auth: string };

async function makeUser(): Promise<TestActor> {
  const userId = new Types.ObjectId();
  const email = `user-${userId}@test.com`;
  await User.create({
    _id: userId,
    personalDetails: { email, firstName: "Test", lastName: "User" },
  });
  const auth = await generateTestToken({
    id: userId.toString(),
    email,
    type: "user",
    role: "Customer",
  });
  return { userId, auth };
}

describe("Customer receipt issuance", () => {
  let businessId: Types.ObjectId;
  let tableId: Types.ObjectId;
  let burgerId: Types.ObjectId;
  let friesId: Types.ObjectId;
  let saladId: Types.ObjectId;
  let waiter: TestActor;

  async function makeMember(
    onDuty = true,
    business = businessId,
  ): Promise<TestActor> {
    const actor = await makeUser();
    await Employee.create({
      businessId: business,
      userId: actor.userId,
      allEmployeeRoles: ["Manager"],
      taxNumber: `EMP-${new Types.ObjectId()}`,
      joinDate: new Date("2024-01-15"),
      vacationDaysPerYear: 20,
      active: true,
      onDuty,
    });
    return actor;
  }

  async function createStaffTab(
    overrides: {
      salesInstanceStatus?: string;
      business?: Types.ObjectId;
      point?: Types.ObjectId;
      responsible?: Types.ObjectId;
      billNumber?: number;
      billRequestedAt?: Date;
    } = {},
  ) {
    return SalesInstance.create({
      businessId: overrides.business ?? businessId,
      salesPointId: overrides.point ?? tableId,
      dailyReferenceNumber: 1,
      guests: 2,
      salesInstanceStatus: overrides.salesInstanceStatus ?? "Occupied",
      openedByUserId: overrides.responsible ?? waiter.userId,
      openedAsRole: "employee",
      responsibleByUserId: overrides.responsible ?? waiter.userId,
      ...(overrides.billNumber !== undefined
        ? { billNumber: overrides.billNumber }
        : {}),
      ...(overrides.billRequestedAt
        ? { billRequestedAt: overrides.billRequestedAt }
        : {}),
    });
  }

  async function createBatch(
    salesInstanceId: Types.ObjectId,
    identificationCode: string,
    business = businessId,
  ) {
    return createTestBatch({
      businessId: business,
      salesInstanceId,
      identificationCode,
      sentByUserId: waiter.userId,
    });
  }

  async function createOrder(params: {
    salesInstanceId: Types.ObjectId;
    batchId?: Types.ObjectId;
    goodId?: Types.ObjectId;
    addOns?: Types.ObjectId[];
    gross?: number;
    net?: number;
    billingStatus?: string;
    components?: Array<{
      businessGoodId: Types.ObjectId;
      sellingPrice: number;
      taxCategory?: string;
    }>;
    orderTaxAmount?: number;
  }) {
    return Order.create({
      businessId,
      salesInstanceId: params.salesInstanceId,
      businessGoodId: params.goodId ?? burgerId,
      addOns: params.addOns,
      components: params.components,
      batchId: params.batchId,
      dailyReferenceNumber: 1,
      billingStatus: params.billingStatus ?? "Open",
      orderStatus: "Sent",
      orderGrossPrice: params.gross ?? params.net ?? 20,
      orderNetPrice: params.net ?? 20,
      orderCostPrice: 5,
      ...(params.orderTaxAmount !== undefined
        ? { orderTaxAmount: params.orderTaxAmount }
        : {}),
      createdByUserId: waiter.userId,
      createdAsRole: "employee",
    });
  }

  const post = (
    url: string,
    actor: TestActor,
    payload: Record<string, unknown> = {},
  ) =>
    getTestApp().then((app) =>
      app.inject({
        method: "POST",
        url,
        headers: { authorization: actor.auth },
        payload,
      }),
    );

  const get = (url: string, actor: TestActor) =>
    getTestApp().then((app) =>
      app.inject({
        method: "GET",
        url,
        headers: { authorization: actor.auth },
      }),
    );

  const recordPayment = (
    actor: TestActor,
    salesInstanceId: Types.ObjectId,
    payload: Record<string, unknown>,
  ) =>
    getTestApp().then((app) =>
      app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: {
          authorization: actor.auth,
          "Idempotency-Key": new Types.ObjectId().toString(),
        },
        payload: {
          salesInstanceId: salesInstanceId.toString(),
          ...payload,
        },
      }),
    );

  const settleTab = async () => {
    const tab = await createStaffTab();
    const batch = await createBatch(tab._id, `BATCH-${tab._id}`);
    await createOrder({
      salesInstanceId: tab._id,
      batchId: batch._id,
      goodId: saladId,
      net: 10,
    });
    const bill = await post(
      `/api/v1/salesInstances/${tab._id}/requestBill`,
      waiter,
    );
    expect(bill.statusCode, bill.body).toBe(200);
    const closed = await recordPayment(waiter, tab._id, {
      paymentMethodType: "Cash",
      methodBranch: "Cash",
      amount: 10,
    });
    expect(closed.statusCode, closed.body).toBe(201);
    return { tab, receipt: closed.json().receipt as ICustomerReceipt };
  };

  afterAll(() => {
    if (originalAppBaseUrl === undefined) delete process.env.APP_BASE_URL;
    else process.env.APP_BASE_URL = originalAppBaseUrl;
  });

  beforeEach(async () => {
    process.env.APP_BASE_URL = "https://app.example.com";
    const owner = await createTestOwnerCompany();
    await Company.findByIdAndUpdate(owner.company._id, {
      legalName: "Test Restaurant LLC",
      taxNumber: "TAX-417",
    });
    const business = await createTestBusiness({
      companyId: owner.company._id,
      tradeName: "Test Restaurant",
      email: "test@restaurant.com",
      phoneNumber: "1234567890",
      currencyTrade: "USD",
      timezone: "America/New_York",
      address: validAddress,
      taxConfig: {
        Food: 10,
        "Non-alcoholic drinks": 0,
        "Alcoholic drinks": 20,
        Merchandise: 0,
        Tobacco: 0,
        Tip: 10,
      },
    });
    businessId = business._id;
    const table = await SalesPoint.create({
      businessId,
      salesPointName: "Table 1",
      salesPointType: "table",
      selfOrdering: false,
      qrCode: "f".repeat(64),
    });
    tableId = table._id;
    waiter = await makeMember();
    const burger = await BusinessGood.create({
      businessId,
      name: "Burger",
      keyword: "burger",
      mainCategory: "Food",
      taxCategory: "Food",
      allergens: ["Gluten", "Milk"],
      onMenu: true,
      available: true,
      addOn: false,
      sellingPrice: 20,
      costPrice: 5,
    });
    burgerId = burger._id;
    const fries = await BusinessGood.create({
      businessId,
      name: "Fries",
      keyword: "fries",
      mainCategory: "Food",
      taxCategory: "Food",
      allergens: ["Gluten"],
      onMenu: true,
      available: true,
      addOn: true,
      sellingPrice: 2,
      costPrice: 1,
    });
    friesId = fries._id;
    const salad = await BusinessGood.create({
      businessId,
      name: "Salad",
      keyword: "salad",
      mainCategory: "Food",
      taxCategory: "Food",
      onMenu: true,
      available: true,
      addOn: false,
      sellingPrice: 10,
      costPrice: 2,
    });
    saladId = salad._id;
  });

  it("issues an immutable receipt and final bill snapshot on a covering payment", async () => {
    const tab = await createStaffTab();
    const batch = await createBatch(tab._id, "BATCH-R1");
    await createOrder({
      salesInstanceId: tab._id,
      batchId: batch._id,
      goodId: burgerId,
      addOns: [friesId],
      net: 22,
    });
    const billResponse = await post(
      `/api/v1/salesInstances/${tab._id}/requestBill`,
      waiter,
    );
    expect(billResponse.statusCode, billResponse.body).toBe(200);
    expect(billResponse.json().bill.billNumber).toBe(1);

    const partial = await recordPayment(waiter, tab._id, {
      paymentMethodType: "Card",
      methodBranch: "Visa",
      amount: 5,
    });
    expect(partial.statusCode, partial.body).toBe(201);
    expect(partial.json().receipt).toBeUndefined();

    const beforeSettlement = await get(
      `/api/v1/salesInstances/${tab._id}/receipt`,
      waiter,
    );
    expect(beforeSettlement.statusCode).toBe(409);
    expect(isProblemDetails(beforeSettlement)).toBe(true);

    const closing = await recordPayment(waiter, tab._id, {
      paymentMethodType: "Card",
      methodBranch: "Visa",
      amount: 17,
      tipAmount: 2,
      tenderedAmount: 19,
    });
    expect(closing.statusCode, closing.body).toBe(201);
    const body = closing.json();
    expect(body.salesInstanceClosed).toBe(true);
    const receipt = body.receipt as ICustomerReceipt;
    expect(receipt).toMatchObject({
      copyKind: "original",
      receiptNumber: 1,
      billNumber: 1,
      currency: "USD",
      timezone: "America/New_York",
      venue: { tradeName: "Test Restaurant", address: validAddress },
      company: { legalName: "Test Restaurant LLC", taxNumber: "TAX-417" },
      salesPoint: { name: "Table 1", type: "table" },
      totalOwed: 22,
      totalSettled: 22,
      outstandingBalance: 0,
    });
    expect(receipt.issuedAt).toBeTruthy();
    expect(receipt.workDay).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(receipt.batches).toEqual([{ identificationCode: "BATCH-R1" }]);
    expect(receipt.lines[0]).toMatchObject({
      mainGoodName: "Burger",
      addOnNames: ["Fries"],
      netAmount: 22,
      uncharged: false,
      allergens: ["Gluten", "Milk"],
    });
    expect(receipt.payments).toEqual([
      {
        paymentMethodType: "Card",
        methodBranch: "Visa",
        amount: 5,
        tipAmount: 0,
        tenderedAmount: 5,
        changeAmount: 0,
        keptAmount: 0,
      },
      {
        paymentMethodType: "Card",
        methodBranch: "Visa",
        amount: 17,
        tipAmount: 2,
        tenderedAmount: 19,
        changeAmount: 0,
        keptAmount: 0,
      },
    ]);
    expect(receipt.taxBreakdown).toEqual([
      { category: "Food", ratePercent: 10, taxableAmount: 22, taxAmount: 2 },
      { category: "Tip", ratePercent: 10, taxableAmount: 2, taxAmount: 0.18 },
    ]);

    const storedInstance = await SalesInstance.findById(tab._id).select(
      "salesInstanceStatus receiptNumber receiptIssuedAt",
    );
    expect(storedInstance?.salesInstanceStatus).toBe("Closed");
    expect(storedInstance?.receiptNumber).toBe(1);
    expect(storedInstance?.receiptIssuedAt).toBeInstanceOf(Date);

    const storedDocs = await CustomerDocument.find({
      salesInstanceId: tab._id,
    }).lean<Array<{ kind: string; number: number; status: string; body: unknown }>>();
    expect(storedDocs.map((doc) => `${doc.kind}:${doc.number}:${doc.status}`).sort()).toEqual([
      "bill:1:active",
      "receipt:1:active",
    ]);

    const readReceipt = await get(
      `/api/v1/salesInstances/${tab._id}/receipt`,
      waiter,
    );
    expect(readReceipt.statusCode, readReceipt.body).toBe(200);
    expect(readReceipt.json()).toMatchObject({
      copyKind: "reprint",
      receiptNumber: 1,
      billNumber: 1,
    });
    expect(readReceipt.json().lines).toEqual(receipt.lines);
    expect(readReceipt.json().payments).toEqual(receipt.payments);

    const readBill = await get(
      `/api/v1/salesInstances/${tab._id}/bill`,
      waiter,
    );
    expect(readBill.statusCode, readBill.body).toBe(200);
    expect(readBill.json()).toMatchObject({
      copyKind: "reprint",
      billNumber: 1,
      totalOwed: 22,
      totalSettled: 22,
      outstandingBalance: 0,
    });

    // Later edits, deletions, and catalogue/tax changes never rewrite either
    // frozen snapshot.
    await Order.updateMany(
      { salesInstanceId: tab._id },
      { $set: { orderNetPrice: 999, billingStatus: "Void" } },
    );
    await Payment.deleteMany({ salesInstanceId: tab._id });
    await BusinessGood.findByIdAndUpdate(burgerId, {
      name: "Changed Burger",
      allergens: ["Peanuts"],
      taxCategory: "Merchandise",
    });
    await Business.findByIdAndUpdate(businessId, {
      taxConfig: { Food: 50, Tip: 50 },
      tradeName: "Changed Venue",
      currencyTrade: "EUR",
    });
    await Order.deleteMany({ salesInstanceId: tab._id });

    const frozenReceipt = await get(
      `/api/v1/salesInstances/${tab._id}/receipt`,
      waiter,
    );
    expect(frozenReceipt.statusCode, frozenReceipt.body).toBe(200);
    expect(frozenReceipt.json().receiptNumber).toBe(1);
    expect(frozenReceipt.json().copyKind).toBe("reprint");
    expect(frozenReceipt.json().venue.tradeName).toBe("Test Restaurant");
    expect(frozenReceipt.json().currency).toBe("USD");
    expect(frozenReceipt.json().lines).toEqual(receipt.lines);
    expect(frozenReceipt.json().payments).toEqual(receipt.payments);
    expect(frozenReceipt.json().taxBreakdown).toEqual(receipt.taxBreakdown);

    const frozenBill = await get(`/api/v1/salesInstances/${tab._id}/bill`, waiter);
    expect(frozenBill.statusCode, frozenBill.body).toBe(200);
    expect(frozenBill.json().billNumber).toBe(1);
    expect(frozenBill.json().venue.tradeName).toBe("Test Restaurant");
    expect(frozenBill.json().currency).toBe("USD");
    expect(frozenBill.json().lines).toEqual(receipt.lines.map(
      ({ allergens: _allergens, ...line }) => line,
    ));
  });

  it("issues a receipt on zero-owed close with no payments and an explicit none allergen state", async () => {
    const tab = await createStaffTab({ salesInstanceStatus: "Bill" });
    const batch = await createBatch(tab._id, "BATCH-R2");
    await createOrder({
      salesInstanceId: tab._id,
      batchId: batch._id,
      goodId: saladId,
      net: 10,
      billingStatus: "Invitation",
    });

    const response = await post(
      `/api/v1/salesInstances/${tab._id}/closeZeroOwedBill`,
      waiter,
    );
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().receipt).toMatchObject({
      copyKind: "original",
      receiptNumber: 1,
      totalOwed: 0,
      totalSettled: 0,
      outstandingBalance: 0,
      payments: [],
      lines: [
        expect.objectContaining({
          mainGoodName: "Salad",
          billingStatus: "Invitation",
          uncharged: true,
          allergens: [],
        }),
      ],
    });
    expect(response.json().receipt.billNumber).toBeUndefined();
  });

  it("records over-tender change and off-record kept cash without a recorded tip", async () => {
    const first = await createStaffTab();
    const firstBatch = await createBatch(first._id, "BATCH-C1");
    await createOrder({
      salesInstanceId: first._id,
      batchId: firstBatch._id,
      goodId: saladId,
      net: 10,
    });
    const changed = await recordPayment(waiter, first._id, {
      paymentMethodType: "Cash",
      methodBranch: "Cash",
      amount: 10,
      tenderedAmount: 20,
      surplusDisposition: "change",
    });
    expect(changed.statusCode, changed.body).toBe(201);
    expect(changed.json().receipt.payments[0]).toMatchObject({
      amount: 10,
      tipAmount: 0,
      tenderedAmount: 20,
      changeAmount: 10,
      keptAmount: 0,
    });
    const storedChange = await Payment.findOne({
      salesInstanceId: first._id,
    }).lean<{
      tenderedAmount?: number;
      changeAmount?: number;
      keptAmount?: number;
    }>();
    expect(storedChange).toMatchObject({
      tenderedAmount: 20,
      changeAmount: 10,
      keptAmount: 0,
    });

    const second = await createStaffTab();
    const secondBatch = await createBatch(second._id, "BATCH-C2");
    await createOrder({
      salesInstanceId: second._id,
      batchId: secondBatch._id,
      goodId: saladId,
      net: 10,
    });
    const kept = await recordPayment(waiter, second._id, {
      paymentMethodType: "Cash",
      methodBranch: "Cash",
      amount: 10,
      tenderedAmount: 15,
      surplusDisposition: "keep",
    });
    expect(kept.statusCode, kept.body).toBe(201);
    expect(kept.json().receipt.payments[0]).toMatchObject({
      amount: 10,
      tipAmount: 0,
      tenderedAmount: 15,
      changeAmount: 0,
      keptAmount: 5,
    });
    expect(
      kept
        .json()
        .receipt.taxBreakdown.some(
          (row: { category: string }) => row.category === "Tip",
        ),
    ).toBe(false);

    const third = await createStaffTab();
    const thirdBatch = await createBatch(third._id, "BATCH-C3");
    await createOrder({
      salesInstanceId: third._id,
      batchId: thirdBatch._id,
      goodId: saladId,
      net: 10,
    });
    const tipped = await recordPayment(waiter, third._id, {
      paymentMethodType: "Card",
      methodBranch: "Visa",
      amount: 10,
      tenderedAmount: 15,
      surplusDisposition: "tip",
    });
    expect(tipped.statusCode, tipped.body).toBe(201);
    expect(tipped.json().receipt.payments[0]).toMatchObject({
      amount: 10,
      tipAmount: 5,
      tenderedAmount: 15,
    });
  });

  it("stamps per-category tax including add-ons and falls back for legacy paid lines", async () => {
    const tab = await createStaffTab();
    const batch = await createBatch(tab._id, "BATCH-T1");
    const drink = await BusinessGood.create({
      businessId,
      name: "Beer",
      keyword: "beer",
      mainCategory: "Beverage",
      taxCategory: "Alcoholic drinks",
      onMenu: true,
      available: true,
      addOn: true,
      sellingPrice: 10,
      costPrice: 4,
    });
    const mixed = await createOrder({
      salesInstanceId: tab._id,
      batchId: batch._id,
      goodId: burgerId,
      addOns: [drink._id],
      net: 20,
      gross: 20,
      components: [
        { businessGoodId: burgerId, sellingPrice: 10, taxCategory: "Food" },
        {
          businessGoodId: drink._id,
          sellingPrice: 10,
          taxCategory: "Alcoholic drinks",
        },
      ],
    });
    const response = await recordPayment(waiter, tab._id, {
      paymentMethodType: "Card",
      methodBranch: "Visa",
      amount: 20,
    });
    expect(response.statusCode, response.body).toBe(201);

    const storedMixed = await Order.findById(mixed._id).lean<{
      orderTaxAmount?: number;
      orderTaxBreakdown?: unknown;
    }>();
    expect(storedMixed?.orderTaxAmount).toBe(2.58);
    expect(storedMixed?.orderTaxBreakdown).toEqual([
      {
        category: "Food",
        ratePercent: 10,
        taxableAmount: 10,
        taxAmount: 0.91,
      },
      {
        category: "Alcoholic drinks",
        ratePercent: 20,
        taxableAmount: 10,
        taxAmount: 1.67,
      },
    ]);

    const receipt = response.json().receipt as ICustomerReceipt;
    const taxByCategory = new Map(
      receipt.taxBreakdown.map((row) => [row.category, row]),
    );
    expect(taxByCategory.get("Food")).toMatchObject({
      ratePercent: 10,
      taxableAmount: 10,
      taxAmount: 0.91,
    });
    expect(taxByCategory.get("Alcoholic drinks")).toMatchObject({
      ratePercent: 20,
      taxableAmount: 10,
      taxAmount: 1.67,
    });

    // A legacy settled line with aggregate stamped tax but no category split
    // attributes that tax to its resolved main category on the receipt.
    const legacyTab = await createStaffTab({ salesInstanceStatus: "Bill" });
    const legacyBatch = await createBatch(legacyTab._id, "BATCH-T2");
    await createOrder({
      salesInstanceId: legacyTab._id,
      batchId: legacyBatch._id,
      goodId: saladId,
      net: 10,
      billingStatus: "Paid",
      orderTaxAmount: 0.9,
    });
    const legacyClosed = await post(
      `/api/v1/salesInstances/${legacyTab._id}/closeZeroOwedBill`,
      waiter,
    );
    expect(legacyClosed.statusCode, legacyClosed.body).toBe(200);
    expect(legacyClosed.json().receipt.taxBreakdown).toEqual([
      { category: "Food", ratePercent: 10, taxableAmount: 10, taxAmount: 0.9 },
    ]);

    const orphanTab = await createStaffTab({ salesInstanceStatus: "Bill" });
    const orphanBatch = await createBatch(orphanTab._id, "BATCH-T3");
    await createOrder({
      salesInstanceId: orphanTab._id,
      batchId: orphanBatch._id,
      goodId: new Types.ObjectId(),
      net: 4,
      billingStatus: "Paid",
      orderTaxAmount: 0.4,
    });
    const orphanClosed = await post(
      `/api/v1/salesInstances/${orphanTab._id}/closeZeroOwedBill`,
      waiter,
    );
    expect(orphanClosed.statusCode, orphanClosed.body).toBe(200);
    expect(orphanClosed.json().receipt.taxBreakdown).toEqual([
      { category: "Food", ratePercent: 10, taxableAmount: 4, taxAmount: 0.4 },
    ]);

    // Legacy component lines without a breakdown attribute their stamped tax
    // across the resolved component categories instead of dropping it.
    const componentTab = await createStaffTab({ salesInstanceStatus: "Bill" });
    const componentBatch = await createBatch(componentTab._id, "BATCH-T4");
    await createOrder({
      salesInstanceId: componentTab._id,
      batchId: componentBatch._id,
      goodId: burgerId,
      addOns: [drink._id],
      net: 20,
      billingStatus: "Paid",
      orderTaxAmount: 3,
      components: [
        { businessGoodId: burgerId, sellingPrice: 10 },
        { businessGoodId: drink._id, sellingPrice: 10 },
      ],
    });
    const componentClosed = await post(
      `/api/v1/salesInstances/${componentTab._id}/closeZeroOwedBill`,
      waiter,
    );
    expect(componentClosed.statusCode, componentClosed.body).toBe(200);
    expect(componentClosed.json().receipt.taxBreakdown).toEqual([
      { category: "Food", ratePercent: 10, taxableAmount: 10, taxAmount: 1.5 },
      {
        category: "Alcoholic drinks",
        ratePercent: 20,
        taxableAmount: 10,
        taxAmount: 1.5,
      },
    ]);
  });

  it("consumes no receipt number when a settlement transaction rolls back", async () => {
    const tab = await createStaffTab();
    const batch = await createBatch(tab._id, "BATCH-RB1");
    await createOrder({
      salesInstanceId: tab._id,
      batchId: batch._id,
      goodId: saladId,
      net: 10,
    });
    const session = await mongoose.startSession();
    session.startTransaction();
    const allocated = await allocateDocumentNumber({
      businessId,
      kind: "receipt",
      session,
    });
    expect(allocated).toBe(1);
    await session.abortTransaction();
    await session.endSession();

    expect(
      await DocumentSequence.findOne({ businessId, kind: "receipt" }).lean(),
    ).toBeNull();
    expect(
      await CustomerDocument.countDocuments({ salesInstanceId: tab._id }),
    ).toBe(0);

    const closed = await recordPayment(waiter, tab._id, {
      paymentMethodType: "Cash",
      methodBranch: "Cash",
      amount: 10,
    });
    expect(closed.statusCode, closed.body).toBe(201);
    expect(closed.json().receipt.receiptNumber).toBe(1);
  });

  it("allocates independent monotonic receipt numbers without duplicates under concurrency", async () => {
    const tabs = await Promise.all([
      createStaffTab(),
      createStaffTab(),
      createStaffTab(),
    ]);
    for (const [index, tab] of tabs.entries()) {
      const batch = await createBatch(tab._id, `BATCH-N${index}`);
      await createOrder({
        salesInstanceId: tab._id,
        batchId: batch._id,
        goodId: saladId,
        net: 10,
      });
    }
    const responses = await Promise.all(
      tabs.map((tab) =>
        recordPayment(waiter, tab._id, {
          paymentMethodType: "Cash",
          methodBranch: "Cash",
          amount: 10,
        }),
      ),
    );
    for (const response of responses) {
      expect(response.statusCode, response.body).toBe(201);
    }
    const numbers = responses
      .map((response) => response.json().receipt.receiptNumber as number)
      .sort((a, b) => a - b);
    expect(numbers).toEqual([1, 2, 3]);
    // Independent receipt sequence never advances the bill sequence.
    const nextTab = await createStaffTab();
    const bill = await post(
      `/api/v1/salesInstances/${nextTab._id}/requestBill`,
      waiter,
    );
    expect(bill.json().bill.billNumber).toBe(1);
  });

  it("refuses receipt and bill reads to an outsider and receipts to an open tab", async () => {
    const tab = await createStaffTab();
    const outsider = await makeUser();
    const batch = await createBatch(tab._id, "BATCH-F1");
    await createOrder({
      salesInstanceId: tab._id,
      batchId: batch._id,
      goodId: saladId,
      net: 10,
    });

    const openReceipt = await get(
      `/api/v1/salesInstances/${tab._id}/receipt`,
      waiter,
    );
    expect(openReceipt.statusCode).toBe(409);
    expect(isProblemDetails(openReceipt)).toBe(true);
    expect(
      (await get(`/api/v1/salesInstances/${tab._id}/receipt`, outsider))
        .statusCode,
    ).toBe(403);

    const closed = await recordPayment(waiter, tab._id, {
      paymentMethodType: "Cash",
      methodBranch: "Cash",
      amount: 10,
    });
    expect(closed.statusCode, closed.body).toBe(201);
    expect(
      (await get(`/api/v1/salesInstances/${tab._id}/receipt`, outsider))
        .statusCode,
    ).toBe(403);
    expect(
      (await get(`/api/v1/salesInstances/${tab._id}/bill`, outsider))
        .statusCode,
    ).toBe(403);
  });

  it("mints a unique review QR block per receipt and preserves it on reprint", async () => {
    const first = await settleTab();
    const reviewQr = first.receipt.reviewQr;
    expect(reviewQr.token).toMatch(/^[a-f0-9]{64}$/);
    expect(reviewQr.url).toBe(
      `https://app.example.com/review/${reviewQr.token}`,
    );
    expect(reviewQr.qrDataUrl).toBe(
      await QRCode.toDataURL(reviewQr.url, {
        errorCorrectionLevel: "M",
        margin: 1,
        width: 240,
      }),
    );

    const storedReceipt = await CustomerDocument.findOne({
      salesInstanceId: first.tab._id,
      kind: "receipt",
    }).lean<{ body: ICustomerReceipt }>();
    expect(storedReceipt?.body.reviewQr).toEqual(reviewQr);

    const reprint = await get(
      `/api/v1/salesInstances/${first.tab._id}/receipt`,
      waiter,
    );
    expect(reprint.statusCode, reprint.body).toBe(200);
    expect(reprint.json().copyKind).toBe("reprint");
    expect(reprint.json().reviewQr).toEqual(reviewQr);

    const bill = await get(
      `/api/v1/salesInstances/${first.tab._id}/bill`,
      waiter,
    );
    expect(bill.statusCode, bill.body).toBe(200);
    expect(bill.json().reviewQr).toBeUndefined();

    const second = await settleTab();
    expect(second.receipt.reviewQr.token).not.toBe(reviewQr.token);
    expect(second.receipt.reviewQr.url).toBe(
      `https://app.example.com/review/${second.receipt.reviewQr.token}`,
    );
    expect(second.receipt.reviewQr.qrDataUrl).not.toBe(reviewQr.qrDataUrl);
  });

  it("keeps a path prefix from the trusted app base URL in the review link", async () => {
    vi.stubEnv("APP_BASE_URL", "https://app.example.com/my-app/");
    try {
      const { receipt } = await settleTab();
      expect(receipt.reviewQr.url).toBe(
        `https://app.example.com/my-app/review/${receipt.reviewQr.token}`,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("fails clearly and rolls back settlement when no trusted app base URL is configured", async () => {
    const tab = await createStaffTab();
    const batch = await createBatch(tab._id, "BATCH-NOURL");
    await createOrder({
      salesInstanceId: tab._id,
      batchId: batch._id,
      goodId: saladId,
      net: 10,
    });

    vi.stubEnv("APP_BASE_URL", "");
    vi.stubEnv("PUBLIC_APP_URL", "");
    vi.stubEnv("FRONTEND_URL", "");
    try {
      const failed = await recordPayment(waiter, tab._id, {
        paymentMethodType: "Cash",
        methodBranch: "Cash",
        amount: 10,
      });
      expect(failed.statusCode).toBe(500);
      expect(isProblemDetails(failed)).toBe(true);
      expect(
        (await SalesInstance.findById(tab._id))?.salesInstanceStatus,
      ).not.toBe("Closed");
      expect(
        await CustomerDocument.countDocuments({ salesInstanceId: tab._id }),
      ).toBe(0);
      expect(
        await DocumentSequence.findOne({
          businessId,
          kind: "receipt",
        }).lean(),
      ).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }

    const retried = await recordPayment(waiter, tab._id, {
      paymentMethodType: "Cash",
      methodBranch: "Cash",
      amount: 10,
    });
    expect(retried.statusCode, retried.body).toBe(201);
    expect(retried.json().receipt.receiptNumber).toBe(1);
    expect(retried.json().receipt.reviewQr.url).toMatch(
      /^https:\/\/app\.example\.com\/review\/[a-f0-9]{64}$/,
    );
  });
});
