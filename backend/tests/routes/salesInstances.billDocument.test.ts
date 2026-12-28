/**
 * Customer bill — numbering and required-content projection.
 *
 * The first request-bill on an open staff tab assigns the next lifelong
 * per-Business bill number and returns the original customer bill. Repeat
 * requests and reads return the same number with live content marked as a
 * reprint. Failures are RFC 9457 problem details.
 */
import { describe, it, expect, beforeEach } from "vitest";
import mongoose, { Types } from "mongoose";

import { generateTestToken, getTestApp } from "../setup.ts";
import { isProblemDetails } from "../helpers/problemDetails.ts";
import { testRequestHeaders } from "../helpers/idempotency.ts";
import {
  createTestBatch,
  createTestBusiness,
  createTestOwnerCompany,
} from "../helpers/fixtures.ts";
import Business from "../../src/models/business.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import Company from "../../src/models/company.ts";
import DailySalesReport from "../../src/models/dailySalesReport.ts";
import Employee from "../../src/models/employee.ts";
import Order from "../../src/models/order.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import SalesPoint from "../../src/models/salesPoint.ts";
import User from "../../src/models/user.ts";
import { allocateDocumentNumber } from "../../src/documents/documentSequence.ts";
import { runTxnWithTransientRetry } from "../../src/mongo/runTxnWithTransientRetry.ts";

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
  auth: string;
};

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

describe("Customer bill", () => {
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
      openedAsRole?: string;
      dailyReferenceNumber?: number;
      business?: Types.ObjectId;
      point?: Types.ObjectId;
      responsible?: Types.ObjectId;
    } = {},
  ) {
    const instance = await SalesInstance.create({
      businessId: overrides.business ?? businessId,
      salesPointId: overrides.point ?? tableId,
      dailyReferenceNumber: overrides.dailyReferenceNumber ?? 1000,
      guests: 2,
      salesInstanceStatus: overrides.salesInstanceStatus ?? "Occupied",
      openedByUserId: overrides.responsible ?? waiter.userId,
      openedAsRole: overrides.openedAsRole ?? "employee",
      responsibleByUserId: overrides.responsible ?? waiter.userId,
    });
    return instance;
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
    orderStatus?: string;
    promotionApplyed?: string;
    discountPercentage?: number;
    business?: Types.ObjectId;
  }) {
    return Order.create({
      businessId: params.business ?? businessId,
      salesInstanceId: params.salesInstanceId,
      businessGoodId: params.goodId ?? burgerId,
      addOns: params.addOns,
      batchId: params.batchId,
      dailyReferenceNumber: 1000,
      billingStatus: params.billingStatus ?? "Open",
      orderStatus: params.orderStatus ?? "Sent",
      orderGrossPrice: params.gross ?? 20,
      orderNetPrice: params.net ?? 20,
      orderCostPrice: 5,
      promotionApplyed: params.promotionApplyed,
      discountPercentage: params.discountPercentage,
      createdByUserId: waiter.userId,
      createdAsRole: "employee",
    });
  }

  function requestBill(
    actor: TestActor,
    salesInstanceId: Types.ObjectId,
    payload?: Record<string, unknown>,
  ) {
    return getTestApp().then((app) =>
      app.inject({
        method: "POST",
        url: `/api/v1/salesInstances/${salesInstanceId}/requestBill`,
        headers: testRequestHeaders("POST", actor.auth),
        payload,
      }),
    );
  }

  function readBill(actor: TestActor, salesInstanceId: Types.ObjectId) {
    return getTestApp().then((app) =>
      app.inject({
        method: "GET",
        url: `/api/v1/salesInstances/${salesInstanceId}/bill`,
        headers: { authorization: actor.auth },
      }),
    );
  }

  function recordPayment(
    actor: TestActor,
    salesInstanceId: Types.ObjectId,
    payload: Record<string, unknown>,
  ) {
    return getTestApp().then((app) =>
      app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: testRequestHeaders("POST", actor.auth),
        payload: {
          salesInstanceId: salesInstanceId.toString(),
          ...payload,
        },
      }),
    );
  }

  beforeEach(async () => {
    const owner = await createTestOwnerCompany();
    await Company.findByIdAndUpdate(owner.company._id, {
      legalName: "Test Restaurant LLC",
      taxNumber: "TAX-416",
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
        "Alcoholic drinks": 0,
        Merchandise: 0,
        Tobacco: 0,
        Tip: 0,
      },
    });
    businessId = business._id;

    const table = await SalesPoint.create({
      businessId,
      salesPointName: "Table 1",
      salesPointType: "table",
      selfOrdering: false,
      qrCode: "c".repeat(64),
    });
    tableId = table._id;

    waiter = await makeMember();

    const burger = await BusinessGood.create({
      businessId,
      name: "Burger",
      keyword: "burger",
      mainCategory: "Food",
      taxCategory: "Food",
      onMenu: true,
      available: true,
      addOn: false,
      sellingPrice: 22,
      costPrice: 5,
    });
    burgerId = burger._id;
    const fries = await BusinessGood.create({
      businessId,
      name: "Fries",
      keyword: "fries",
      mainCategory: "Food",
      taxCategory: "Food",
      onMenu: true,
      available: true,
      addOn: true,
      sellingPrice: 3,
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

  it("assigns the first bill number and returns the original customer bill with required content", async () => {
    const tab = await createStaffTab();
    const firstBatch = await createBatch(tab._id, "BATCH-A");
    const secondBatch = await createBatch(tab._id, "BATCH-B");

    await createOrder({
      salesInstanceId: tab._id,
      batchId: firstBatch._id,
      goodId: burgerId,
      addOns: [friesId],
      gross: 22,
      net: 20,
      promotionApplyed: "Lunch deal",
    });
    await createOrder({
      salesInstanceId: tab._id,
      batchId: secondBatch._id,
      goodId: saladId,
      gross: 10,
      net: 9,
      discountPercentage: 10,
    });
    await createOrder({
      salesInstanceId: tab._id,
      batchId: secondBatch._id,
      goodId: burgerId,
      gross: 5,
      net: 5,
      billingStatus: "Void",
    });
    await createOrder({
      salesInstanceId: tab._id,
      batchId: secondBatch._id,
      goodId: burgerId,
      gross: 5,
      net: 5,
      billingStatus: "Invitation",
    });
    // A draft is not a committed line and never appears on the bill.
    await createOrder({
      salesInstanceId: tab._id,
      goodId: burgerId,
      gross: 20,
      net: 20,
      orderStatus: "Draft",
    });

    const partial = await recordPayment(waiter, tab._id, {
      paymentMethodType: "Card",
      methodBranch: "Visa",
      amount: 5,
      tipAmount: 1,
    });
    expect(partial.statusCode, partial.body).toBe(201);

    const response = await requestBill(waiter, tab._id);

    expect(response.statusCode, response.body).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({
      salesInstanceId: tab._id.toString(),
      salesInstanceStatus: "Bill",
    });

    const bill = body.bill;
    expect(bill).toMatchObject({
      copyKind: "original",
      billNumber: 1,
      currency: "USD",
      timezone: "America/New_York",
      venue: {
        tradeName: "Test Restaurant",
        address: validAddress,
      },
      company: {
        legalName: "Test Restaurant LLC",
        taxNumber: "TAX-416",
      },
      salesPoint: {
        name: "Table 1",
        type: "table",
      },
      totalOwed: 29,
      totalSettled: 5,
      outstandingBalance: 24,
    });
    expect(bill.issuedAt).toBeTruthy();
    const expectedWorkDay = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(bill.issuedAt));
    expect(bill.workDay).toBe(expectedWorkDay);

    expect(bill.batches.map((b: { identificationCode: string }) => b.identificationCode)).toEqual([
      "BATCH-A",
      "BATCH-B",
    ]);

    expect(bill.lines).toHaveLength(4);
    expect(bill.lines[0]).toMatchObject({
      mainGoodName: "Burger",
      addOnNames: ["Fries"],
      grossAmount: 22,
      netAmount: 20,
      billingStatus: "Open",
      uncharged: false,
      promotionName: "Lunch deal",
    });
    expect(bill.lines[1]).toMatchObject({
      mainGoodName: "Salad",
      grossAmount: 10,
      netAmount: 9,
      billingStatus: "Open",
      uncharged: false,
      manualDiscountPercentage: 10,
    });
    expect(bill.lines[2]).toMatchObject({
      mainGoodName: "Burger",
      billingStatus: "Void",
      uncharged: true,
    });
    expect(bill.lines[3]).toMatchObject({
      mainGoodName: "Burger",
      billingStatus: "Invitation",
      uncharged: true,
    });

    // Tax breakdown by category on amounts still chargeable: 29 at 10%
    // tax-inclusive draws 2.64 (1.82 + 0.82, rounded per line).
    expect(bill.taxBreakdown).toEqual([
      {
        category: "Food",
        ratePercent: 10,
        taxableAmount: 29,
        taxAmount: 2.64,
      },
    ]);

    expect(bill.payments).toEqual([
      expect.objectContaining({
        paymentMethodType: "Card",
        methodBranch: "Visa",
        amount: 5,
        tipAmount: 1,
      }),
    ]);

    // A bill is never a receipt and never carries a review QR or handover pass.
    expect(bill.reviewQr).toBeUndefined();
    expect(bill.handoverPass).toBeUndefined();

    const stored = await SalesInstance.findById(tab._id)
      .select("salesInstanceStatus billNumber billRequestedAt")
      .lean<{
        salesInstanceStatus: string;
        billNumber?: number;
        billRequestedAt?: Date;
      }>();
    expect(stored?.salesInstanceStatus).toBe("Bill");
    expect(stored?.billNumber).toBe(1);
    expect(stored?.billRequestedAt).toBeInstanceOf(Date);
  });

  it("assigns monotonic lifelong numbers per Business, independent across Businesses and work days", async () => {
    const firstTab = await createStaffTab({ dailyReferenceNumber: 1000 });
    const secondTab = await createStaffTab({ dailyReferenceNumber: 2000 });

    const first = await requestBill(waiter, firstTab._id);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().bill).toMatchObject({
      billNumber: 1,
      copyKind: "original",
    });

    const second = await requestBill(waiter, secondTab._id);
    expect(second.statusCode, second.body).toBe(200);
    expect(second.json().bill).toMatchObject({
      billNumber: 2,
      copyKind: "original",
    });

    const repeat = await requestBill(waiter, firstTab._id);
    expect(repeat.statusCode, repeat.body).toBe(200);
    expect(repeat.json().bill).toMatchObject({
      billNumber: 1,
      copyKind: "reprint",
    });

    // A different Business starts its own bill sequence at 1.
    const otherOwner = await createTestOwnerCompany();
    const otherBusiness = await createTestBusiness({
      companyId: otherOwner.company._id,
      tradeName: "Other Restaurant",
      currencyTrade: "USD",
      address: validAddress,
    });
    const otherPoint = await SalesPoint.create({
      businessId: otherBusiness._id,
      salesPointName: "Table 1",
      salesPointType: "table",
      qrCode: "e".repeat(64),
    });
    const otherWaiter = await makeMember(true, otherBusiness._id);
    const otherTab = await createStaffTab({
      business: otherBusiness._id,
      point: otherPoint._id,
      responsible: otherWaiter.userId,
    });

    const other = await requestBill(otherWaiter, otherTab._id);
    expect(other.statusCode, other.body).toBe(200);
    expect(other.json().bill).toMatchObject({
      billNumber: 1,
      copyKind: "original",
    });

    // The receipt sequence is independent of the bill sequence.
    const receiptNumber = await runTxnWithTransientRetry(async (session) => {
      const number = await allocateDocumentNumber({
        businessId,
        kind: "receipt",
        session,
      });
      return { type: "commit" as const, value: number };
    });
    expect(receiptNumber.value).toBe(1);

    const thirdTab = await createStaffTab();
    const third = await requestBill(waiter, thirdTab._id);
    expect(third.statusCode, third.body).toBe(200);
    expect(third.json().bill).toMatchObject({ billNumber: 3 });
  });

  it("consumes no bill number when the bill request transaction rolls back", async () => {
    const tab = await createStaffTab();
    const session = await mongoose.startSession();
    session.startTransaction();
    const allocated = await allocateDocumentNumber({
      businessId,
      kind: "bill",
      session,
    });
    expect(allocated).toBe(1);
    await session.abortTransaction();
    await session.endSession();

    const response = await requestBill(waiter, tab._id);

    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().bill).toMatchObject({
      billNumber: 1,
      copyKind: "original",
    });
  });

  it("never duplicates a bill number under concurrent requests", async () => {
    const firstTab = await createStaffTab();
    const secondTab = await createStaffTab();

    const responses = await Promise.all([
      requestBill(waiter, firstTab._id),
      requestBill(waiter, secondTab._id),
    ]);

    for (const response of responses) {
      expect(response.statusCode, response.body).toBe(200);
    }
    const numbers = responses
      .map((response) => response.json().bill.billNumber)
      .sort((a, b) => a - b);
    expect(numbers).toEqual([1, 2]);
  });

  it("assigns a number to a seeded Bill tab missing one and marks later reads as reprints", async () => {
    const seeded = await createStaffTab({ salesInstanceStatus: "Bill" });
    const first = await requestBill(waiter, seeded._id);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json().bill).toMatchObject({
      billNumber: 1,
      copyKind: "original",
    });

    const numbered = await createStaffTab({
      salesInstanceStatus: "Bill",
    });
    await SalesInstance.findByIdAndUpdate(numbered._id, {
      billNumber: 7,
      billRequestedAt: new Date("2026-01-01T12:00:00.000Z"),
    });
    const reprint = await requestBill(waiter, numbered._id);
    expect(reprint.statusCode, reprint.body).toBe(200);
    expect(reprint.json().bill).toMatchObject({
      billNumber: 7,
      copyKind: "reprint",
    });

    // A seeded numbered Bill row missing its request timestamp gets a stable
    // server-owned issue time on the next request, never a drifting now().
    const untimed = await createStaffTab({ salesInstanceStatus: "Bill" });
    await SalesInstance.findByIdAndUpdate(untimed._id, { billNumber: 8 });
    const firstRead = await requestBill(waiter, untimed._id);
    expect(firstRead.statusCode, firstRead.body).toBe(200);
    expect(firstRead.json().bill).toMatchObject({
      billNumber: 8,
      copyKind: "reprint",
    });
    const storedTimed = await SalesInstance.findById(untimed._id)
      .select("billRequestedAt")
      .lean<{ billRequestedAt?: Date }>();
    expect(storedTimed?.billRequestedAt).toBeInstanceOf(Date);
    const secondRead = await requestBill(waiter, untimed._id);
    expect(secondRead.statusCode, secondRead.body).toBe(200);
    expect(secondRead.json().bill.issuedAt).toBe(
      firstRead.json().bill.issuedAt,
    );
  });

  it("refuses reading a bill to a caller outside the venue", async () => {
    const tab = await createStaffTab();
    await requestBill(waiter, tab._id);
    const outsider = await makeUser();

    const response = await readBill(outsider, tab._id);

    expect(response.statusCode).toBe(403);
    expect(isProblemDetails(response)).toBe(true);
  });

  it("refuses reading a bill before any request as a conflict", async () => {
    const tab = await createStaffTab();

    const response = await readBill(waiter, tab._id);

    expect(response.statusCode).toBe(409);
    expect(isProblemDetails(response)).toBe(true);
  });

  it("returns the same number with live updated content marked as a reprint", async () => {
    const tab = await createStaffTab();
    const firstBatch = await createBatch(tab._id, "BATCH-1");
    await createOrder({
      salesInstanceId: tab._id,
      batchId: firstBatch._id,
      goodId: burgerId,
      gross: 20,
      net: 20,
    });

    const original = await requestBill(waiter, tab._id);
    expect(original.statusCode, original.body).toBe(200);
    expect(original.json().bill).toMatchObject({
      billNumber: 1,
      copyKind: "original",
      totalOwed: 20,
      outstandingBalance: 20,
    });

    // A later send adds a line under the same bill number.
    const secondBatch = await createBatch(tab._id, "BATCH-2");
    await createOrder({
      salesInstanceId: tab._id,
      batchId: secondBatch._id,
      goodId: saladId,
      gross: 10,
      net: 10,
    });

    const repeat = await requestBill(waiter, tab._id);
    expect(repeat.statusCode, repeat.body).toBe(200);
    expect(repeat.json().bill).toMatchObject({
      billNumber: 1,
      copyKind: "reprint",
      totalOwed: 30,
      outstandingBalance: 30,
    });
    expect(repeat.json().bill.lines).toHaveLength(2);
    expect(
      repeat.json().bill.batches.map(
        (batch: { identificationCode: string }) => batch.identificationCode,
      ),
    ).toEqual(["BATCH-1", "BATCH-2"]);

    // A void amendment flags the line uncharged and lowers what is owed.
    await DailySalesReport.create({
      businessId,
      dailyReferenceNumber: 1000,
      isDailyReportOpen: true,
      timeCountdownToClose: Date.now() + 86_400_000,
    });
    const lineToVoid = repeat.json().bill.lines[1];
    const voided = await getTestApp().then((app) =>
      app.inject({
        method: "PATCH",
        url: `/api/v1/orders/${lineToVoid.orderId}/void`,
        headers: testRequestHeaders("PATCH", waiter.auth),
        payload: { reasonCode: "wrongItem" },
      }),
    );
    expect(voided.statusCode, voided.body).toBe(200);

    // A partial payment updates payments applied and the outstanding balance.
    const paid = await recordPayment(waiter, tab._id, {
      paymentMethodType: "Cash",
      methodBranch: "Cash",
      amount: 5,
    });
    expect(paid.statusCode, paid.body).toBe(201);

    const read = await readBill(waiter, tab._id);
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json()).toMatchObject({
      billNumber: 1,
      copyKind: "reprint",
      totalOwed: 20,
      totalSettled: 5,
      outstandingBalance: 15,
    });
    expect(read.json().lines[1]).toMatchObject({
      mainGoodName: "Salad",
      billingStatus: "Void",
      uncharged: true,
    });
    expect(read.json().payments).toEqual([
      expect.objectContaining({
        paymentMethodType: "Cash",
        methodBranch: "Cash",
        amount: 5,
        tipAmount: 0,
      }),
    ]);
    expect(read.json().taxBreakdown).toEqual([
      {
        category: "Food",
        ratePercent: 10,
        taxableAmount: 20,
        taxAmount: 1.82,
      },
    ]);
  });

  it("rejects client-supplied bill number and snapshot fields", async () => {
    const tab = await createStaffTab();

    for (const payload of [
      { billNumber: 99 },
      { copyKind: "reprint" },
      { bill: { billNumber: 99, lines: [] } },
    ]) {
      const response = await requestBill(waiter, tab._id, payload);
      expect(response.statusCode).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
    }

    const stored = await SalesInstance.findById(tab._id)
      .select("salesInstanceStatus billNumber")
      .lean<{ salesInstanceStatus: string; billNumber?: number }>();
    expect(stored?.salesInstanceStatus).toBe("Occupied");
    expect(stored?.billNumber).toBeUndefined();
  });
});
