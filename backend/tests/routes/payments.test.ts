/**
 * Payments routes — recording a Cash/Card settlement on a staff tab's bill,
 * the cash-is-staff-only rule, attribution to the signed-in employee
 * membership, multiple payments and the outstanding balance, close-when-
 * covered, the bill read exposing payments/balance, and RFC 9457 refusals.
 */
import { describe, it, expect, beforeEach } from "vitest";
import mongoose, { Types } from "mongoose";

import { generateTestToken, getTestApp } from "../setup.ts";
import { isProblemDetails } from "../helpers/problemDetails.ts";
import {
  createTestBatch,
  createTestBusiness,
  createTestOwnerCompany,
} from "../helpers/fixtures.ts";
import Employee from "../../src/models/employee.ts";
import Order from "../../src/models/order.ts";
import Payment from "../../src/models/payment.ts";
import AttemptIdempotency from "../../src/models/attemptIdempotency.ts";
import Reservation from "../../src/models/reservation.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import SalesPoint from "../../src/models/salesPoint.ts";
import User from "../../src/models/user.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import Business from "../../src/models/business.ts";
import type {
  GoodsTaxCategory,
  TaxCategory,
} from "restaurant-pos-packages/enums";
import type { IOrderComponent } from "restaurant-pos-packages/interfaces/IOrder";
import closeOrders from "../../src/orders/closeOrders.ts";
import DailySalesReport from "../../src/models/dailySalesReport.ts";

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

describe("Payments: record settlement on a staff tab", () => {
  let paymentKeySequence = 0;
  let businessId: Types.ObjectId;
  let tableId: Types.ObjectId;
  let staffTabId: Types.ObjectId;
  let businessGoodId: Types.ObjectId;
  let waiter: TestActor;

  async function makeMember(
    roles: string[] = ["Manager"],
    onDuty = true,
  ): Promise<TestActor> {
    const actor = await makeUser();
    await Employee.create({
      businessId,
      userId: actor.userId,
      allEmployeeRoles: roles,
      taxNumber: `EMP-${new Types.ObjectId()}`,
      joinDate: new Date("2024-01-15"),
      vacationDaysPerYear: 20,
      active: true,
      onDuty,
    });
    return actor;
  }

  async function createOrderFor(params: {
    salesInstanceId?: Types.ObjectId;
    batchId?: Types.ObjectId;
    orderNetPrice?: number;
    orderGrossPrice?: number;
    billingStatus?: string;
    orderStatus?: string;
    addOns?: Types.ObjectId[];
    components?: IOrderComponent[];
  } = {}) {
    return Order.create({
      businessId,
      salesInstanceId: params.salesInstanceId ?? staffTabId,
      businessGoodId,
      batchId: params.batchId,
      dailyReferenceNumber: 1,
      billingStatus: params.billingStatus ?? "Open",
      orderStatus: params.orderStatus ?? "Sent",
      orderGrossPrice: params.orderGrossPrice ?? params.orderNetPrice ?? 20,
      orderNetPrice: params.orderNetPrice ?? 20,
      orderCostPrice: 5,
      addOns: params.addOns,
      components: params.components,
      createdByUserId: waiter.userId,
      createdAsRole: "employee",
    });
  }

  async function createStaffTab(): Promise<{
    salesInstanceId: Types.ObjectId;
    batchId: Types.ObjectId;
  }> {
    const instance = await SalesInstance.create({
      businessId,
      salesPointId: tableId,
      dailyReferenceNumber: 1,
      guests: 2,
      salesInstanceStatus: "Occupied",
      openedByUserId: waiter.userId,
      openedAsRole: "employee",
      responsibleByUserId: waiter.userId,
    });
    const batch = await createTestBatch({
      businessId,
      salesInstanceId: instance._id,
      identificationCode: `PAY-${new Types.ObjectId().toString()}`,
      sentByUserId: waiter.userId,
    });
    return { salesInstanceId: instance._id, batchId: batch._id };
  }

  beforeEach(async () => {
    const owner = await createTestOwnerCompany();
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

    const table = await SalesPoint.create({
      businessId,
      salesPointName: "Table 1",
      salesPointType: "table",
      selfOrdering: false,
      qrCode: "b".repeat(64),
    });
    tableId = table._id;

    waiter = await makeMember(["Manager"]);

    const good = await BusinessGood.create({
      businessId,
      name: "Burger",
      keyword: "burger",
      mainCategory: "Food",
      onMenu: true,
      available: true,
      sellingPrice: 20,
      costPrice: 5,
    });
    businessGoodId = good._id;

    const tab = await createStaffTab();
    staffTabId = tab.salesInstanceId;
    await createOrderFor({ batchId: tab.batchId, orderNetPrice: 20 });
  });

  function nextPaymentKey(): string {
    paymentKeySequence += 1;
    return `pay-test-${paymentKeySequence}`;
  }

  function paymentPayload(overrides: Record<string, unknown> = {}) {
    return {
      salesInstanceId: staffTabId.toString(),
      paymentMethodType: "Cash",
      methodBranch: "Cash",
      amount: 20,
      ...overrides,
    };
  }

  it("requires an Idempotency-Key header on staff Pay", async () => {
    const app = await getTestApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth },
      payload: paymentPayload(),
    });

    expect(response.statusCode).toBe(400);
    expect(isProblemDetails(response)).toBe(true);
    expect(
      await Payment.countDocuments({ salesInstanceId: staffTabId }),
    ).toBe(0);
  });

  it("replays the first payment on a same-key retry without recording it twice", async () => {
    const app = await getTestApp();
    const key = "pay-retry-once";

    const first = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: {
        authorization: waiter.auth,
        "Idempotency-Key": key,
      },
      payload: paymentPayload({ amount: 5 }),
    });
    expect(first.statusCode, first.body).toBe(201);

    const retry = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: {
        authorization: waiter.auth,
        "Idempotency-Key": key,
      },
      payload: paymentPayload({ amount: 5 }),
    });

    expect(retry.statusCode).toBe(201);
    expect(retry.headers["idempotency-key"]).toBe(key);
    expect(retry.json()).toEqual(first.json());
    expect(
      await Payment.countDocuments({ salesInstanceId: staffTabId }),
    ).toBe(1);
  });

  it("rejects a same-key Pay with a different payload", async () => {
    const app = await getTestApp();
    const key = "pay-different-payload";

    const first = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: {
        authorization: waiter.auth,
        "Idempotency-Key": key,
      },
      payload: paymentPayload({ amount: 5 }),
    });
    expect(first.statusCode, first.body).toBe(201);

    const different = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: {
        authorization: waiter.auth,
        "Idempotency-Key": key,
      },
      payload: paymentPayload({ amount: 4 }),
    });

    expect(different.statusCode).toBe(409);
    expect(isProblemDetails(different)).toBe(true);
    expect(
      await Payment.countDocuments({ salesInstanceId: staffTabId }),
    ).toBe(1);
  });

  it("rejects an in-flight duplicate same-key Pay with 409 and records no second payment", async () => {
    const app = await getTestApp();
    const key = "pay-in-flight-duplicate";
    const headers = {
      authorization: waiter.auth,
      "Idempotency-Key": key,
    };

    const first = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers,
      payload: paymentPayload({ amount: 5 }),
    });
    expect(first.statusCode, first.body).toBe(201);

    // Put the recorded attempt back in flight as if the first reply had not
    // completed yet; the same-key duplicate must not start a second payment.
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
    const duplicate = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers,
      payload: paymentPayload({ amount: 5 }),
    });

    expect(duplicate.statusCode).toBe(409);
    expect(isProblemDetails(duplicate)).toBe(true);
    expect(duplicate.json().detail).toMatch(/already in progress/i);
    expect(
      await Payment.countDocuments({ salesInstanceId: staffTabId }),
    ).toBe(1);
  });

  it("replays a completed decline and records a new-key Pay as a new attempt", async () => {
    const app = await getTestApp();
    await SalesInstance.findByIdAndUpdate(staffTabId, {
      responsibleByUserId: new Types.ObjectId(),
    });
    const declineKey = "pay-declined-once";

    const declined = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: {
        authorization: waiter.auth,
        "Idempotency-Key": declineKey,
      },
      payload: paymentPayload(),
    });
    expect(declined.statusCode).toBe(403);
    expect(isProblemDetails(declined)).toBe(true);

    // Even once the same caller is responsible, the stored decline replays.
    await SalesInstance.findByIdAndUpdate(staffTabId, {
      responsibleByUserId: waiter.userId,
    });
    const replayed = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: {
        authorization: waiter.auth,
        "Idempotency-Key": declineKey,
      },
      payload: paymentPayload(),
    });
    expect(replayed.statusCode).toBe(403);
    expect(replayed.json()).toEqual(declined.json());
    expect(
      await Payment.countDocuments({ salesInstanceId: staffTabId }),
    ).toBe(0);

    const newAttempt = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: {
        authorization: waiter.auth,
        "Idempotency-Key": "pay-new-after-decline",
      },
      payload: paymentPayload(),
    });
    expect(newAttempt.statusCode, newAttempt.body).toBe(201);
    expect(
      await Payment.countDocuments({ salesInstanceId: staffTabId }),
    ).toBe(1);
  });

  it("records a cash payment with attribution and settled status", async () => {
    const app = await getTestApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload(),
    });

    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body.payment).toMatchObject({
      businessId: businessId.toString(),
      salesInstanceId: staffTabId.toString(),
      paymentMethodType: "Cash",
      methodBranch: "Cash",
      amount: 20,
      takenByUserId: waiter.userId.toString(),
      takenByCapacity: "employee",
      status: "settled",
    });
    expect(body.payment.takenAt).toBeTruthy();
    expect(body.payment.providerReference).toBeUndefined();
    expect(body.outstandingBalance).toBe(0);
    expect(body.salesInstanceClosed).toBe(true);

    const stored = await Payment.findOne({ salesInstanceId: staffTabId }).lean<{
      businessId: Types.ObjectId;
      paymentMethodType: string;
      methodBranch: string;
      amount: number;
      takenByUserId: Types.ObjectId;
      takenByCapacity: string;
      takenAt: Date;
      status: string;
      deleted?: boolean;
    }>();
    expect(stored).toBeTruthy();
    expect(String(stored?.businessId)).toBe(String(businessId));
    expect(String(stored?.takenByUserId)).toBe(String(waiter.userId));
    expect(stored?.takenByCapacity).toBe("employee");
    expect(stored?.status).toBe("settled");
    expect(stored?.deleted).toBe(false);
    expect(stored?.takenAt).toBeInstanceOf(Date);
  });

  it("records a card payment for each card network branch", async () => {
    const app = await getTestApp();
    const branches = [
      "Visa",
      "Mastercard",
      "American Express",
      "Discover",
      "Diners Club",
      "Maestro",
    ];

    for (const branch of branches) {
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload({
          paymentMethodType: "Card",
          methodBranch: branch,
          amount: 1,
        }),
      });
      expect(response.statusCode, branch).toBe(201);
      expect(response.json().payment).toMatchObject({
        paymentMethodType: "Card",
        methodBranch: branch,
        status: "settled",
      });
    }
  });

  it("rejects a mismatched method type/branch pair and an unsupported type", async () => {
    const app = await getTestApp();

    const cashCardBranch = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({ methodBranch: "Visa" }),
    });
    expect(cashCardBranch.statusCode).toBe(400);
    expect(isProblemDetails(cashCardBranch)).toBe(true);

    const cardCashBranch = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({
        paymentMethodType: "Card",
        methodBranch: "Cash",
      }),
    });
    expect(cardCashBranch.statusCode).toBe(400);

    const crypto = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({
        paymentMethodType: "Crypto",
        methodBranch: "Bitcoin",
      }),
    });
    expect(crypto.statusCode).toBe(400);

    expect(await Payment.countDocuments({ salesInstanceId: staffTabId })).toBe(0);
  });

  it("rejects server-owned fields and non-positive amounts at the boundary", async () => {
    const app = await getTestApp();

    const serverOwned = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({
        takenByUserId: new Types.ObjectId().toString(),
        status: "pending",
      }),
    });
    expect(serverOwned.statusCode).toBe(400);
    expect(isProblemDetails(serverOwned)).toBe(true);

    const zero = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({ amount: 0 }),
    });
    expect(zero.statusCode).toBe(400);
  });

  it("rejects cash and card on a self-service channel", async () => {
    const app = await getTestApp();
    const selfServicePoint = await SalesPoint.create({
      businessId,
      salesPointName: "Self order QR",
      salesPointType: "table",
      selfOrdering: true,
      qrCode: "c".repeat(64),
    });
    const selfServiceInstance = await SalesInstance.create({
      businessId,
      salesPointId: selfServicePoint._id,
      dailyReferenceNumber: 1,
      guests: 1,
      salesInstanceStatus: "Occupied",
      openedByUserId: waiter.userId,
      openedAsRole: "customer",
      responsibleByUserId: waiter.userId,
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({
        salesInstanceId: selfServiceInstance._id.toString(),
      }),
    });

    expect(response.statusCode).toBe(400);
    expect(isProblemDetails(response)).toBe(true);
    expect(response.json().detail).toMatch(/staff tab/i);

    const cardResponse = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({
        salesInstanceId: selfServiceInstance._id.toString(),
        paymentMethodType: "Card",
        methodBranch: "Visa",
      }),
    });
    expect(cardResponse.statusCode).toBe(409);
    expect(isProblemDetails(cardResponse)).toBe(true);
    expect(
      await Payment.countDocuments({ salesInstanceId: selfServiceInstance._id }),
    ).toBe(0);
  });

  it("refuses an off-duty employee, a customer, and a caller from another venue", async () => {
    const app = await getTestApp();
    const offDuty = await makeMember(["Manager"], false);
    const customer = await makeUser();
    const otherOwner = await createTestOwnerCompany();
    const otherBusiness = await createTestBusiness({
      companyId: otherOwner.company._id,
      tradeName: "Other",
      legalName: "Other LLC",
      email: "other@restaurant.com",
      phoneNumber: "1234567891",
      taxNumber: `TAX-${new Types.ObjectId()}`,
      currencyTrade: "USD",
      address: validAddress,
    });
    const foreign = await makeUser();
    await Employee.create({
      businessId: otherBusiness._id,
      userId: foreign.userId,
      allEmployeeRoles: ["Manager"],
      taxNumber: `EMP-${new Types.ObjectId()}`,
      joinDate: new Date("2024-01-15"),
      vacationDaysPerYear: 20,
      active: true,
      onDuty: true,
    });

    for (const actor of [offDuty, customer, foreign]) {
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: actor.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload(),
      });
      expect(response.statusCode).toBe(403);
      expect(isProblemDetails(response)).toBe(true);
    }
    expect(await Payment.countDocuments({ salesInstanceId: staffTabId })).toBe(0);
  });

  it("settles one bill with several partial payments and closes when covered", async () => {
    const app = await getTestApp();

    const first = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({ amount: 12.5 }),
    });
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({
      totalNetOwed: 20,
      totalSettled: 12.5,
      outstandingBalance: 7.5,
      salesInstanceClosed: false,
    });

    const stillOpen = await SalesInstance.findById(staffTabId).lean<{
      salesInstanceStatus: string;
    }>();
    expect(stillOpen?.salesInstanceStatus).toBe("Occupied");
    expect(
      await Order.countDocuments({
        salesInstanceId: staffTabId,
        billingStatus: "Open",
      }),
    ).toBe(1);

    const billBefore = await app.inject({
      method: "GET",
      url: `/api/v1/salesInstances/${staffTabId}`,
      headers: { authorization: waiter.auth },
    });
    expect(billBefore.statusCode).toBe(200);
    expect(billBefore.json()).toMatchObject({
      totalNetOwed: 20,
      totalSettled: 12.5,
      outstandingBalance: 7.5,
    });
    expect(billBefore.json().payments).toHaveLength(1);

    const second = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({
        paymentMethodType: "Card",
        methodBranch: "Visa",
        amount: 7.5,
      }),
    });
    expect(second.statusCode).toBe(201);
    expect(second.json()).toMatchObject({
      totalNetOwed: 20,
      totalSettled: 20,
      outstandingBalance: 0,
      salesInstanceClosed: true,
    });

    const closed = await SalesInstance.findById(staffTabId).lean<{
      salesInstanceStatus: string;
      closedAt?: Date;
      closedByUserId?: Types.ObjectId;
    }>();
    expect(closed?.salesInstanceStatus).toBe("Closed");
    expect(closed?.closedAt).toBeInstanceOf(Date);
    expect(String(closed?.closedByUserId)).toBe(String(waiter.userId));
    const settledOrders = await Order.find({
      salesInstanceId: staffTabId,
    }).lean<Array<{ billingStatus: string; paymentMethod?: unknown }>>();
    expect(settledOrders.every((order) => order.billingStatus === "Paid")).toBe(
      true,
    );

    const billAfter = await app.inject({
      method: "GET",
      url: `/api/v1/salesInstances/${staffTabId}`,
      headers: { authorization: waiter.auth },
    });
    expect(billAfter.json().payments).toHaveLength(2);
    expect(billAfter.json().payments[0]).toMatchObject({
      paymentMethodType: "Cash",
      methodBranch: "Cash",
      amount: 12.5,
      takenByUserId: waiter.userId.toString(),
      takenByCapacity: "employee",
      status: "settled",
    });
    expect(billAfter.json().outstandingBalance).toBe(0);
    expect(billAfter.json().salesInstanceStatus).toBe("Closed");

    const afterClose = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({ amount: 1 }),
    });
    expect(afterClose.statusCode).toBe(409);
    expect(isProblemDetails(afterClose)).toBe(true);
  });

  it("records a fixed tip on a card payment, attributed to the employee who took it", async () => {
    const app = await getTestApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({
        paymentMethodType: "Card",
        methodBranch: "Visa",
        amount: 20,
        tipAmount: 3,
      }),
    });

    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body.payment).toMatchObject({
      paymentMethodType: "Card",
      methodBranch: "Visa",
      amount: 20,
      tipAmount: 3,
      takenByUserId: waiter.userId.toString(),
      takenByCapacity: "employee",
      status: "settled",
    });
    // The tip never settles the bill: settled covers the amount only.
    expect(body).toMatchObject({
      totalSettled: 20,
      outstandingBalance: 0,
      salesInstanceClosed: true,
      tenderedAmount: 23,
      changeAmount: 0,
    });

    const stored = await Payment.findOne({ salesInstanceId: staffTabId }).lean<{
      tipAmount?: number;
      takenByUserId: Types.ObjectId;
    }>();
    expect(stored?.tipAmount).toBe(3);
    expect(String(stored?.takenByUserId)).toBe(String(waiter.userId));
  });

  it("records a percentage tip on a card payment, rounded to the minor unit", async () => {
    const app = await getTestApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({
        paymentMethodType: "Card",
        methodBranch: "Mastercard",
        amount: 7.5,
        tipPercentage: 15,
      }),
    });

    expect(response.statusCode).toBe(201);
    // 15% of the 7.50 payment is 1.125, recorded as 1.13.
    expect(response.json().payment).toMatchObject({
      paymentMethodType: "Card",
      methodBranch: "Mastercard",
      amount: 7.5,
      tipAmount: 1.13,
      takenByUserId: waiter.userId.toString(),
    });
    expect(response.json()).toMatchObject({
      tenderedAmount: 8.63,
      changeAmount: 0,
      totalSettled: 7.5,
      outstandingBalance: 12.5,
      salesInstanceClosed: false,
    });
  });

  it("rejects a tip on a cash payment, fixed or percentage", async () => {
    const app = await getTestApp();

    for (const tip of [{ tipAmount: 2 }, { tipPercentage: 10 }]) {
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload(tip),
      });
      expect(response.statusCode).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
      expect(response.json().detail).toMatch(/cash.*tip/i);
    }
    expect(await Payment.countDocuments({ salesInstanceId: staffTabId })).toBe(0);
  });

  it("rejects giving both a fixed tip amount and a tip percentage", async () => {
    const app = await getTestApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({
        paymentMethodType: "Card",
        methodBranch: "Visa",
        tipAmount: 2,
        tipPercentage: 10,
      }),
    });

    expect(response.statusCode).toBe(400);
    expect(isProblemDetails(response)).toBe(true);
    expect(await Payment.countDocuments({ salesInstanceId: staffTabId })).toBe(0);
  });

  it("returns change on an over-tendered cash payment and records no tip", async () => {
    const app = await getTestApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({ amount: 20, tenderedAmount: 25 }),
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().payment).toMatchObject({
      paymentMethodType: "Cash",
      amount: 20,
      tipAmount: 0,
    });
    expect(response.json()).toMatchObject({
      tenderedAmount: 25,
      changeAmount: 5,
      totalSettled: 20,
      outstandingBalance: 0,
      salesInstanceClosed: true,
    });

    const stored = await Payment.findOne({ salesInstanceId: staffTabId }).lean<{
      tipAmount?: number;
    }>();
    expect(stored?.tipAmount ?? 0).toBe(0);
  });

  it("rejects recording cash over-tender surplus as a tip", async () => {
    const app = await getTestApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({
        amount: 20,
        tenderedAmount: 25,
        surplusDisposition: "tip",
      }),
    });

    expect(response.statusCode).toBe(400);
    expect(isProblemDetails(response)).toBe(true);
    expect(response.json().detail).toMatch(/cash.*tip/i);
    expect(await Payment.countDocuments({ salesInstanceId: staffTabId })).toBe(0);
  });

  it("leaves an over-tendered cash surplus with the employee off-record when kept", async () => {
    const app = await getTestApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({
        amount: 20,
        tenderedAmount: 25,
        surplusDisposition: "keep",
      }),
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().payment).toMatchObject({
      paymentMethodType: "Cash",
      amount: 20,
      tipAmount: 0,
    });
    expect(response.json()).toMatchObject({
      tenderedAmount: 25,
      changeAmount: 0,
      keptAmount: 5,
      totalSettled: 20,
      outstandingBalance: 0,
      salesInstanceClosed: true,
    });

    const stored = await Payment.findOne({ salesInstanceId: staffTabId }).lean<{
      tipAmount?: number;
    }>();
    expect(stored?.tipAmount ?? 0).toBe(0);
  });

  it("rejects keeping a digital over-tender surplus off-record", async () => {
    const app = await getTestApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({
        paymentMethodType: "Card",
        methodBranch: "Visa",
        amount: 20,
        tenderedAmount: 25,
        surplusDisposition: "keep",
      }),
    });

    expect(response.statusCode).toBe(400);
    expect(isProblemDetails(response)).toBe(true);
    expect(response.json().detail).toMatch(/cash/i);
    expect(await Payment.countDocuments({ salesInstanceId: staffTabId })).toBe(0);
  });

  it("rejects an unknown surplus disposition at the boundary", async () => {
    const app = await getTestApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({
        paymentMethodType: "Card",
        methodBranch: "Visa",
        amount: 20,
        surplusDisposition: "pocket",
      }),
    });

    expect(response.statusCode).toBe(400);
    expect(isProblemDetails(response)).toBe(true);
    expect(await Payment.countDocuments({ salesInstanceId: staffTabId })).toBe(0);
  });

  it("returns change on an over-tendered digital payment by default", async () => {
    const app = await getTestApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({
        paymentMethodType: "Card",
        methodBranch: "Visa",
        amount: 20,
        tipAmount: 2,
        tenderedAmount: 25,
      }),
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().payment).toMatchObject({ amount: 20, tipAmount: 2 });
    expect(response.json()).toMatchObject({
      tenderedAmount: 25,
      changeAmount: 3,
      totalSettled: 20,
      outstandingBalance: 0,
      salesInstanceClosed: true,
    });
  });

  it("records the difference as tip on an over-tendered digital payment when elected", async () => {
    const app = await getTestApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({
        paymentMethodType: "Card",
        methodBranch: "American Express",
        amount: 20,
        tenderedAmount: 24,
        surplusDisposition: "tip",
      }),
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().payment).toMatchObject({
      amount: 20,
      tipAmount: 4,
      takenByUserId: waiter.userId.toString(),
    });
    expect(response.json()).toMatchObject({
      tenderedAmount: 24,
      changeAmount: 0,
      totalSettled: 20,
      outstandingBalance: 0,
      salesInstanceClosed: true,
    });

    const stored = await Payment.findOne({ salesInstanceId: staffTabId }).lean<{
      tipAmount?: number;
    }>();
    expect(stored?.tipAmount).toBe(4);

    // The recorded tip surfaces on the bill read, attributed to the taker.
    const bill = await app.inject({
      method: "GET",
      url: `/api/v1/salesInstances/${staffTabId}`,
      headers: { authorization: waiter.auth },
    });
    expect(bill.statusCode).toBe(200);
    expect(bill.json().payments[0]).toMatchObject({
      amount: 20,
      tipAmount: 4,
      takenByUserId: waiter.userId.toString(),
      takenByCapacity: "employee",
    });
  });

  it("adds the over-tender surplus to an explicit digital tip", async () => {
    const app = await getTestApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({
        paymentMethodType: "Card",
        methodBranch: "Visa",
        amount: 20,
        tipPercentage: 10,
        tenderedAmount: 25,
        surplusDisposition: "tip",
      }),
    });

    expect(response.statusCode).toBe(201);
    // 10% of 20 is 2, plus the 3 surplus recorded as tip.
    expect(response.json().payment).toMatchObject({ amount: 20, tipAmount: 5 });
    expect(response.json()).toMatchObject({ changeAmount: 0 });
  });

  it("rejects a tendered amount that does not cover the amount plus tip", async () => {
    const app = await getTestApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({
        paymentMethodType: "Card",
        methodBranch: "Visa",
        amount: 20,
        tipAmount: 3,
        tenderedAmount: 22,
      }),
    });

    expect(response.statusCode).toBe(400);
    expect(isProblemDetails(response)).toBe(true);
    expect(await Payment.countDocuments({ salesInstanceId: staffTabId })).toBe(0);
  });

  it("records a zero tip by default on a payment without one", async () => {
    const app = await getTestApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({
        paymentMethodType: "Card",
        methodBranch: "Visa",
        amount: 20,
      }),
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().payment.tipAmount).toBe(0);
    expect(response.json()).toMatchObject({
      tenderedAmount: 20,
      changeAmount: 0,
    });
  });

  it("closes when the tender surpasses the bill and never reports a negative balance", async () => {
    const app = await getTestApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({ amount: 20, tenderedAmount: 25 }),
    });

    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      tenderedAmount: 25,
      changeAmount: 5,
      totalNetOwed: 20,
      totalSettled: 20,
      outstandingBalance: 0,
      salesInstanceClosed: true,
    });
    const closed = await SalesInstance.findById(staffTabId).lean<{
      salesInstanceStatus: string;
    }>();
    expect(closed?.salesInstanceStatus).toBe("Closed");
  });

  it("rejects an amount that surpasses the outstanding balance", async () => {
    const app = await getTestApp();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({ amount: 25 }),
    });

    expect(response.statusCode).toBe(400);
    expect(
      await Payment.countDocuments({ salesInstanceId: staffTabId }),
    ).toBe(0);
    const stillOpen = await SalesInstance.findById(staffTabId).lean<{
      salesInstanceStatus: string;
    }>();
    expect(stillOpen?.salesInstanceStatus).not.toBe("Closed");
  });

  it("completes a linked reservation only when the tab is fully settled", async () => {
    const app = await getTestApp();
    const reservation = await Reservation.create({
      businessId,
      createdByUserId: waiter.userId,
      createdByRole: "employee",
      guestCount: 2,
      reservationStart: new Date(),
      reservationEnd: new Date(Date.now() + 60 * 60 * 1000),
      status: "Seated",
      salesInstanceId: staffTabId,
    });

    const partial = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({ amount: 10 }),
    });
    expect(partial.statusCode).toBe(201);
    expect((await Reservation.findById(reservation._id).lean())?.status).toBe(
      "Seated",
    );

    const final = await app.inject({
      method: "POST",
      url: "/api/v1/payments",
      headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
      payload: paymentPayload({ amount: 10 }),
    });
    expect(final.statusCode).toBe(201);
    expect((await Reservation.findById(reservation._id).lean())?.status).toBe(
      "Completed",
    );
  });

  it("serializes concurrent partial payments so a covered bill closes", async () => {
    const app = await getTestApp();

    const [first, second] = await Promise.all([
      app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload({ amount: 10 }),
      }),
      app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload({
          paymentMethodType: "Card",
          methodBranch: "Visa",
          amount: 10,
        }),
      }),
    ]);

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(
      await Payment.countDocuments({ salesInstanceId: staffTabId }),
    ).toBe(2);
    const closed = await SalesInstance.findById(staffTabId).lean<{
      salesInstanceStatus: string;
    }>();
    expect(closed?.salesInstanceStatus).toBe("Closed");

    const bill = await app.inject({
      method: "GET",
      url: `/api/v1/salesInstances/${staffTabId}`,
      headers: { authorization: waiter.auth },
    });
    expect(bill.json()).toMatchObject({
      totalNetOwed: 20,
      totalSettled: 20,
      outstandingBalance: 0,
    });
  });

  it("reports a zero balance for a bill settled through the legacy per-order path", async () => {
    const app = await getTestApp();
    const legacyInstance = await SalesInstance.create({
      businessId,
      salesPointId: tableId,
      dailyReferenceNumber: 1,
      guests: 1,
      salesInstanceStatus: "Closed",
      openedByUserId: waiter.userId,
      openedAsRole: "customer",
      responsibleByUserId: waiter.userId,
    });
    const batch = await createTestBatch({
      businessId,
      salesInstanceId: legacyInstance._id,
      identificationCode: `LEGACY-${new Types.ObjectId().toString()}`,
      sentAsRole: "customer",
    });
    await createOrderFor({
      salesInstanceId: legacyInstance._id,
      batchId: batch._id,
      orderNetPrice: 30,
      billingStatus: "Paid",
    });

    const bill = await app.inject({
      method: "GET",
      url: `/api/v1/salesInstances/${legacyInstance._id}`,
      headers: { authorization: waiter.auth },
    });

    expect(bill.statusCode).toBe(200);
    expect(bill.json()).toMatchObject({
      totalNetOwed: 30,
      totalSettled: 30,
      outstandingBalance: 0,
      payments: [],
    });
  });

  it("excludes void, invitation, draft and soft-deleted payments from the bill", async () => {
    const app = await getTestApp();
    const tab = await createStaffTab();
    await createOrderFor({
      salesInstanceId: tab.salesInstanceId,
      batchId: tab.batchId,
      orderNetPrice: 20,
    });
    await createOrderFor({
      salesInstanceId: tab.salesInstanceId,
      batchId: tab.batchId,
      orderNetPrice: 999,
      billingStatus: "Void",
    });
    await createOrderFor({
      salesInstanceId: tab.salesInstanceId,
      batchId: tab.batchId,
      orderNetPrice: 888,
      billingStatus: "Invitation",
    });
    // A draft is not part of the bill until sent in a batch.
    await createOrderFor({
      salesInstanceId: tab.salesInstanceId,
      orderNetPrice: 777,
      orderStatus: "Draft",
    });
    await Payment.create({
      businessId,
      salesInstanceId: tab.salesInstanceId,
      paymentMethodType: "Cash",
      methodBranch: "Cash",
      amount: 5,
      takenByUserId: waiter.userId,
      takenByCapacity: "employee",
      takenAt: new Date(),
      status: "settled",
      deleted: true,
      deletedAt: new Date(),
    });

    const bill = await app.inject({
      method: "GET",
      url: `/api/v1/salesInstances/${tab.salesInstanceId}`,
      headers: { authorization: waiter.auth },
    });

    expect(bill.statusCode).toBe(200);
    expect(bill.json()).toMatchObject({
      totalNetOwed: 20,
      totalSettled: 0,
      outstandingBalance: 20,
      payments: [],
    });

    // Like batches and orders, an includeDeleted read surfaces the deleted
    // payment, but it never counts toward the settled balance above.
    const withDeleted = await app.inject({
      method: "GET",
      url: `/api/v1/salesInstances/${tab.salesInstanceId}?includeDeleted=true`,
      headers: { authorization: waiter.auth },
    });
    expect(withDeleted.statusCode).toBe(200);
    expect(withDeleted.json()).toMatchObject({
      totalNetOwed: 20,
      totalSettled: 0,
      outstandingBalance: 20,
    });
    expect(withDeleted.json().payments).toHaveLength(1);
    expect(withDeleted.json().payments[0]).toMatchObject({ amount: 5 });
  });

  describe("settlement tax", () => {
    async function setTaxConfig(
      rates: Partial<Record<TaxCategory, number>>,
    ): Promise<void> {
      const full = {
        Food: 0,
        "Non-alcoholic drinks": 0,
        "Alcoholic drinks": 0,
        Merchandise: 0,
        Tobacco: 0,
        Tip: 0,
        ...rates,
      };
      await Business.findByIdAndUpdate(businessId, { taxConfig: full });
    }

    async function setGoodTaxCategory(
      category: GoodsTaxCategory,
    ): Promise<void> {
      await BusinessGood.findByIdAndUpdate(businessGoodId, {
        taxCategory: category,
      });
    }

    async function createAddOnGood(
      taxCategory: GoodsTaxCategory,
      sellingPrice: number,
    ) {
      return BusinessGood.create({
        businessId,
        name: `Add-on ${new Types.ObjectId()}`,
        keyword: "add-on",
        mainCategory: "Beverage",
        taxCategory,
        addOn: true,
        sellingPrice,
        costPrice: 1,
      });
    }

    /** Main Food 10 at 25% plus an Alcoholic drinks 10 at 10%, net 20. */
    async function mixedComponentLine(tab: {
      salesInstanceId: Types.ObjectId;
      batchId: Types.ObjectId;
    }) {
      const addOn = await createAddOnGood("Alcoholic drinks", 10);
      const order = await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 20,
        orderGrossPrice: 20,
        addOns: [addOn._id],
        components: [
          { businessGoodId, sellingPrice: 10, taxCategory: "Food" },
          {
            businessGoodId: addOn._id,
            sellingPrice: 10,
            taxCategory: "Alcoholic drinks",
          },
        ],
      });
      return { addOn, order };
    }

    it("records the order tax drawn out of the tax-inclusive net price at settlement", async () => {
      await setTaxConfig({ Food: 25 });
      await setGoodTaxCategory("Food");
      const app = await getTestApp();

      // The default tab owes 20 for one Food line; 25% drawn out of a
      // tax-inclusive 20 is 4, and the price the guest pays stays 20.
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload(),
      });

      expect(response.statusCode, response.body).toBe(201);
      const stored = await Order.findOne({
        salesInstanceId: staffTabId,
      }).lean<{ billingStatus?: string; orderNetPrice?: number; orderTaxAmount?: number }>();
      expect(stored?.billingStatus).toBe("Paid");
      expect(stored?.orderNetPrice).toBe(20);
      expect(stored?.orderTaxAmount).toBe(4);
    });

    it("taxes each component at its own category rate at settlement", async () => {
      await setTaxConfig({ Food: 25, "Alcoholic drinks": 10 });
      await setGoodTaxCategory("Food");
      const app = await getTestApp();

      const tab = await createStaffTab();
      const { order } = await mixedComponentLine(tab);

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload({
          salesInstanceId: tab.salesInstanceId.toString(),
        }),
      });
      expect(response.statusCode, response.body).toBe(201);

      // Food: 10 at 25% draws 2; Alcoholic drinks: 10 at 10% draws 0.91.
      // Taxing the whole 20 at the main good's 25% would record 4 instead.
      const stored = await Order.findById(order._id).lean<{
        orderTaxAmount?: number;
      }>();
      expect(stored?.orderTaxAmount).toBe(2.91);
    });

    it("allocates a discount proportionally across components at settlement", async () => {
      await setTaxConfig({ Food: 25, "Alcoholic drinks": 10 });
      const app = await getTestApp();

      const tab = await createStaffTab();
      const addOn = await createAddOnGood("Alcoholic drinks", 10);
      // Gross 20 (10 + 10) discounted to a net of 10: each component
      // carries half the net, 5 and 5.
      const order = await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 10,
        orderGrossPrice: 20,
        addOns: [addOn._id],
        components: [
          { businessGoodId, sellingPrice: 10, taxCategory: "Food" },
          {
            businessGoodId: addOn._id,
            sellingPrice: 10,
            taxCategory: "Alcoholic drinks",
          },
        ],
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload({
          salesInstanceId: tab.salesInstanceId.toString(),
          amount: 10,
        }),
      });
      expect(response.statusCode, response.body).toBe(201);

      // Food: 5 at 25% draws 1; Alcoholic drinks: 5 at 10% draws 0.45.
      const stored = await Order.findById(order._id).lean<{
        orderTaxAmount?: number;
      }>();
      expect(stored?.orderTaxAmount).toBe(1.45);
    });

    it("adjusts the largest component by the residual minor unit", async () => {
      await setTaxConfig({ Food: 25, Merchandise: 0 });
      const app = await getTestApp();

      const tab = await createStaffTab();
      const addOn = await createAddOnGood("Merchandise", 1.03);
      // Two 1.03 components share a 2.05 net: each 1.025 share rounds to
      // 1.03, so the -0.01 residual lands on the largest component — a tie
      // the main good wins — leaving the main good at 1.02.
      const order = await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 2.05,
        orderGrossPrice: 2.06,
        addOns: [addOn._id],
        components: [
          { businessGoodId, sellingPrice: 1.03, taxCategory: "Food" },
          {
            businessGoodId: addOn._id,
            sellingPrice: 1.03,
            taxCategory: "Merchandise",
          },
        ],
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload({
          salesInstanceId: tab.salesInstanceId.toString(),
          amount: 2.05,
        }),
      });
      expect(response.statusCode, response.body).toBe(201);

      // Main good 1.02 at 25% draws 0.20 (1.03 would draw 0.21); the
      // untaxed Merchandise component draws 0.
      const stored = await Order.findById(order._id).lean<{
        orderTaxAmount?: number;
      }>();
      expect(stored?.orderTaxAmount).toBe(0.2);
    });

    it("adjusts the largest component by a positive residual minor unit", async () => {
      await setTaxConfig({ Food: 25.13, Merchandise: 0 });
      const app = await getTestApp();

      const tab = await createStaffTab();
      const untaxedAddOn = await createAddOnGood("Merchandise", 3);
      const taxedAddOn = await createAddOnGood("Food", 4);
      // Components 3.00 + 3.00 + 4.00 share a 10.01 net: each share
      // rounds down (300 + 300 + 400 minor), so the +0.01 residual lands
      // on the largest component — the Food add-on, not the main good.
      const order = await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 10.01,
        orderGrossPrice: 10,
        addOns: [untaxedAddOn._id, taxedAddOn._id],
        components: [
          { businessGoodId, sellingPrice: 3, taxCategory: "Merchandise" },
          {
            businessGoodId: untaxedAddOn._id,
            sellingPrice: 3,
            taxCategory: "Merchandise",
          },
          {
            businessGoodId: taxedAddOn._id,
            sellingPrice: 4,
            taxCategory: "Food",
          },
        ],
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload({
          salesInstanceId: tab.salesInstanceId.toString(),
          amount: 10.01,
        }),
      });
      expect(response.statusCode, response.body).toBe(201);

      // Food component at 4.01 (residual included) draws 0.81 at 25.13%;
      // at 4.00 it would draw 0.80. Untaxed components draw 0.
      const stored = await Order.findById(order._id).lean<{
        orderTaxAmount?: number;
      }>();
      expect(stored?.orderTaxAmount).toBe(0.81);
    });

    it("allocates components in whole yen for a zero-decimal currency", async () => {
      await Business.findByIdAndUpdate(businessId, { currencyTrade: "JPY" });
      await setTaxConfig({ Food: 25, "Alcoholic drinks": 10 });
      const app = await getTestApp();

      const tab = await createStaffTab();
      const addOn = await createAddOnGood("Alcoholic drinks", 10);
      // Two ¥10 components share a ¥15 net: each ¥7.5 share rounds to ¥8
      // in whole yen, so the -¥1 residual lands on the largest component
      // — a tie the main good wins — leaving it at ¥7.
      const order = await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 15,
        orderGrossPrice: 20,
        addOns: [addOn._id],
        components: [
          { businessGoodId, sellingPrice: 10, taxCategory: "Food" },
          {
            businessGoodId: addOn._id,
            sellingPrice: 10,
            taxCategory: "Alcoholic drinks",
          },
        ],
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload({
          salesInstanceId: tab.salesInstanceId.toString(),
          amount: 15,
        }),
      });
      expect(response.statusCode, response.body).toBe(201);

      // Main ¥7 at 25% draws ¥1 (¥8 would draw ¥2); the add-on's ¥8 at
      // 10% draws ¥1. Total ¥2.
      const stored = await Order.findById(order._id).lean<{
        orderTaxAmount?: number;
      }>();
      expect(stored?.orderTaxAmount).toBe(2);
    });

    it("taxes at the frozen component categories after catalogue edits", async () => {
      await setTaxConfig({ Food: 25, "Alcoholic drinks": 10, Merchandise: 0 });
      await setGoodTaxCategory("Food");
      const app = await getTestApp();

      const tab = await createStaffTab();
      const { addOn, order } = await mixedComponentLine(tab);

      // Catalogue edits after send never alter the frozen components: only
      // the rates read from the tax configuration at settlement.
      await BusinessGood.findByIdAndUpdate(businessGoodId, {
        sellingPrice: 99,
        taxCategory: "Merchandise",
      });
      await BusinessGood.findByIdAndUpdate(addOn._id, {
        sellingPrice: 99,
        taxCategory: "Food",
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload({
          salesInstanceId: tab.salesInstanceId.toString(),
        }),
      });
      expect(response.statusCode, response.body).toBe(201);

      const stored = await Order.findById(order._id).lean<{
        orderTaxAmount?: number;
      }>();
      expect(stored?.orderTaxAmount).toBe(2.91);
    });

    it("keeps whole-net main-rate tax on a line with no components", async () => {
      await setTaxConfig({ Food: 25 });
      await setGoodTaxCategory("Food");
      const app = await getTestApp();

      const tab = await createStaffTab();
      const order = await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 20,
        components: [],
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload({
          salesInstanceId: tab.salesInstanceId.toString(),
        }),
      });
      expect(response.statusCode, response.body).toBe(201);

      const stored = await Order.findById(order._id).lean<{
        orderTaxAmount?: number;
      }>();
      expect(stored?.orderTaxAmount).toBe(4);
    });

    it("allocates a zero-priced component set to the main good at settlement", async () => {
      await setTaxConfig({ Food: 25, "Alcoholic drinks": 10 });
      const app = await getTestApp();

      const tab = await createStaffTab();
      const addOn = await createAddOnGood("Alcoholic drinks", 0);
      const order = await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 20,
        addOns: [addOn._id],
        components: [
          { businessGoodId, sellingPrice: 0, taxCategory: "Food" },
          {
            businessGoodId: addOn._id,
            sellingPrice: 0,
            taxCategory: "Alcoholic drinks",
          },
        ],
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload({
          salesInstanceId: tab.salesInstanceId.toString(),
        }),
      });
      expect(response.statusCode, response.body).toBe(201);

      // No component carries a price to proportion by, so the whole net
      // lands on the main good and taxes at its Food rate: 20 at 25% is 4.
      const stored = await Order.findById(order._id).lean<{
        orderTaxAmount?: number;
      }>();
      expect(stored?.orderTaxAmount).toBe(4);
    });

    it("records void and invitation component lines as untaxed at settlement", async () => {
      await setTaxConfig({ Food: 25, "Alcoholic drinks": 10 });
      const app = await getTestApp();

      const tab = await createStaffTab();
      const { order: paidLine } = await mixedComponentLine(tab);
      const components = [
        { businessGoodId, sellingPrice: 10, taxCategory: "Food" as const },
      ];
      const voidLine = await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 999,
        billingStatus: "Void",
        components,
      });
      const invitationLine = await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 888,
        billingStatus: "Invitation",
        components,
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload({
          salesInstanceId: tab.salesInstanceId.toString(),
        }),
      });
      expect(response.statusCode, response.body).toBe(201);

      const lines = await Order.find({
        _id: { $in: [paidLine._id, voidLine._id, invitationLine._id] },
      }).lean<{ _id: Types.ObjectId; orderTaxAmount?: number }[]>();
      const byId = new Map(lines.map((line) => [String(line._id), line]));
      expect(byId.get(String(paidLine._id))?.orderTaxAmount).toBe(2.91);
      expect(byId.get(String(voidLine._id))?.orderTaxAmount).toBe(0);
      expect(byId.get(String(invitationLine._id))?.orderTaxAmount).toBe(0);
    });

    it("taxes components on the legacy close path too", async () => {
      await setTaxConfig({ Food: 25, "Alcoholic drinks": 10, Tip: 10 });
      await DailySalesReport.create({
        businessId,
        dailyReferenceNumber: 1,
        isDailyReportOpen: true,
        timeCountdownToClose: Date.now() + 86_400_000,
      });

      const tab = await createStaffTab();
      const { order } = await mixedComponentLine(tab);

      const session = await mongoose.startSession();
      session.startTransaction();
      try {
        const result = await closeOrders(
          [order._id],
          [
            {
              paymentMethodType: "Card",
              methodBranch: "Visa",
              // 20 settles the line; the 2 overage is this path's tip.
              methodSalesTotal: 22,
            },
          ],
          tab.salesInstanceId,
          session,
        );
        expect(result).toBe(true);
        await session.commitTransaction();
      } finally {
        session.endSession();
      }

      const stored = await Order.findById(order._id).lean<{
        orderTaxAmount?: number;
        orderTips?: number;
        orderTipTaxAmount?: number;
      }>();
      expect(stored?.orderTaxAmount).toBe(2.91);
      // Tip tax is unchanged: the overage tip of 2 at a 10% Tip rate is 0.18.
      expect(stored?.orderTips).toBe(2);
      expect(stored?.orderTipTaxAmount).toBe(0.18);
    });

    it("records void and invitation lines as untaxed at settlement", async () => {
      await setTaxConfig({ Food: 25 });
      await setGoodTaxCategory("Food");
      const app = await getTestApp();

      const tab = await createStaffTab();
      const paidLine = await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 20,
      });
      const voidLine = await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 999,
        billingStatus: "Void",
      });
      const invitationLine = await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 888,
        billingStatus: "Invitation",
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload({ salesInstanceId: tab.salesInstanceId.toString() }),
      });

      expect(response.statusCode, response.body).toBe(201);
      expect(response.json().salesInstanceClosed).toBe(true);

      const lines = await Order.find({
        _id: { $in: [paidLine._id, voidLine._id, invitationLine._id] },
      }).lean<
        {
          _id: Types.ObjectId;
          billingStatus?: string;
          orderTaxAmount?: number;
        }[]
      >();
      const byId = new Map(lines.map((line) => [String(line._id), line]));
      expect(byId.get(String(paidLine._id))).toMatchObject({
        billingStatus: "Paid",
        orderTaxAmount: 4,
      });
      expect(byId.get(String(voidLine._id))).toMatchObject({
        billingStatus: "Void",
        orderTaxAmount: 0,
      });
      expect(byId.get(String(invitationLine._id))).toMatchObject({
        billingStatus: "Invitation",
        orderTaxAmount: 0,
      });
    });

    it("records the Tip-category tax drawn out of a recorded tip", async () => {
      await setTaxConfig({ Tip: 10 });
      const app = await getTestApp();

      // A tip of 11 at a 10% Tip rate carries 1 of tax, drawn out of the
      // tip itself; the recorded tip stays 11.
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload({
          paymentMethodType: "Card",
          methodBranch: "Visa",
          tipAmount: 11,
        }),
      });

      expect(response.statusCode, response.body).toBe(201);
      expect(response.json().payment).toMatchObject({
        tipAmount: 11,
        tipTaxAmount: 1,
      });

      const stored = await Payment.findOne({
        salesInstanceId: staffTabId,
      }).lean<{ tipAmount?: number; tipTaxAmount?: number }>();
      expect(stored?.tipAmount).toBe(11);
      expect(stored?.tipTaxAmount).toBe(1);
    });

    it("records no tip tax on a cash payment", async () => {
      await setTaxConfig({ Tip: 10 });
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload(),
      });

      expect(response.statusCode, response.body).toBe(201);
      expect(response.json().payment).toMatchObject({
        tipAmount: 0,
        tipTaxAmount: 0,
      });
    });

    it("keeps settled tax unchanged when the tax configuration later changes", async () => {
      await setTaxConfig({ Food: 25, Tip: 10 });
      await setGoodTaxCategory("Food");
      const app = await getTestApp();

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload({
          paymentMethodType: "Card",
          methodBranch: "Visa",
          tipAmount: 11,
        }),
      });
      expect(response.statusCode, response.body).toBe(201);

      await setTaxConfig({ Food: 50, Tip: 50 });

      const storedOrder = await Order.findOne({
        salesInstanceId: staffTabId,
      }).lean<{ orderTaxAmount?: number }>();
      expect(storedOrder?.orderTaxAmount).toBe(4);
      const storedPayment = await Payment.findOne({
        salesInstanceId: staffTabId,
      }).lean<{ tipTaxAmount?: number }>();
      expect(storedPayment?.tipTaxAmount).toBe(1);
    });

    it("rounds the recorded order tax to the currency minor unit", async () => {
      await setTaxConfig({ Food: 8 });
      await setGoodTaxCategory("Food");
      const app = await getTestApp();

      // 20 at 8% is 1.48148... drawn out, recorded as 1.48.
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload(),
      });

      expect(response.statusCode, response.body).toBe(201);
      const stored = await Order.findOne({
        salesInstanceId: staffTabId,
      }).lean<{ orderNetPrice?: number; orderTaxAmount?: number }>();
      expect(stored?.orderNetPrice).toBe(20);
      expect(stored?.orderTaxAmount).toBe(1.48);
    });

    it("rounds to whole units for a zero-decimal currency", async () => {
      await Business.findByIdAndUpdate(businessId, { currencyTrade: "JPY" });
      await setTaxConfig({ Food: 8 });
      await setGoodTaxCategory("Food");
      const app = await getTestApp();

      const tab = await createStaffTab();
      await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 100,
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload({
          salesInstanceId: tab.salesInstanceId.toString(),
          amount: 100,
        }),
      });

      expect(response.statusCode, response.body).toBe(201);
      const stored = await Order.findOne({
        salesInstanceId: tab.salesInstanceId,
      }).lean<{ orderTaxAmount?: number }>();
      // 100 at 8% is 7.407... drawn out, recorded as 7 yen.
      expect(stored?.orderTaxAmount).toBe(7);
    });

    it("rounds a percentage tip to whole units for a zero-decimal currency", async () => {
      await Business.findByIdAndUpdate(businessId, { currencyTrade: "JPY" });
      await setTaxConfig({ Tip: 10 });
      const app = await getTestApp();

      const tab = await createStaffTab();
      await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 101,
      });

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload({
          salesInstanceId: tab.salesInstanceId.toString(),
          paymentMethodType: "Card",
          methodBranch: "Visa",
          amount: 101,
          tipPercentage: 10,
        }),
      });

      expect(response.statusCode, response.body).toBe(201);
      // 10% of 101 is 10.1, recorded as 10 yen; its Tip tax at 10% is 1.
      expect(response.json()).toMatchObject({ payment: { tipAmount: 10 } });
      const stored = await Payment.findOne({
        salesInstanceId: tab.salesInstanceId,
      }).lean<{ tipAmount?: number; tipTaxAmount?: number }>();
      expect(stored?.tipAmount).toBe(10);
      expect(stored?.tipTaxAmount).toBe(1);
    });

    it("records zero tax on a settled line when no rate applies", async () => {
      const app = await getTestApp();

      // No tax configuration on the business and no tax category on the
      // good: the settled line still carries its recorded tax, 0.
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload(),
      });

      expect(response.statusCode, response.body).toBe(201);
      const stored = await Order.findOne({
        salesInstanceId: staffTabId,
      }).lean<{ billingStatus?: string; orderTaxAmount?: number }>();
      expect(stored?.billingStatus).toBe("Paid");
      expect(stored?.orderTaxAmount).toBe(0);
    });

    it("records order tax on the legacy close path too", async () => {
      await setTaxConfig({ Food: 25, Tip: 10 });
      await setGoodTaxCategory("Food");
      await DailySalesReport.create({
        businessId,
        dailyReferenceNumber: 1,
        isDailyReportOpen: true,
        timeCountdownToClose: Date.now() + 86_400_000,
      });

      const tab = await createStaffTab();
      const order = await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 20,
      });

      const session = await mongoose.startSession();
      session.startTransaction();
      try {
        const result = await closeOrders(
          [order._id],
          [
            {
              paymentMethodType: "Card",
              methodBranch: "Visa",
              // 20 settles the line; the 2 overage is this path's tip.
              methodSalesTotal: 22,
            },
          ],
          tab.salesInstanceId,
          session,
        );
        expect(result).toBe(true);
        await session.commitTransaction();
      } finally {
        session.endSession();
      }

      const stored = await Order.findById(order._id).lean<{
        billingStatus?: string;
        orderNetPrice?: number;
        orderTaxAmount?: number;
        orderTips?: number;
        orderTipTaxAmount?: number;
      }>();
      expect(stored?.billingStatus).toBe("Paid");
      expect(stored?.orderNetPrice).toBe(20);
      expect(stored?.orderTaxAmount).toBe(4);
      // The overage tip of 2 at a 10% Tip rate carries 0.18 of tax.
      expect(stored?.orderTips).toBe(2);
      expect(stored?.orderTipTaxAmount).toBe(0.18);
    });

    it("untaxes a settled line when it is later voided", async () => {
      await setTaxConfig({ Food: 25 });
      await setGoodTaxCategory("Food");
      // A reopened day (previously closed, open again) accepts voiding a
      // paid line; an open-never-closed day would refuse it as settled.
      await DailySalesReport.create({
        businessId,
        dailyReferenceNumber: 1,
        isDailyReportOpen: true,
        previouslyClosed: true,
        timeCountdownToClose: Date.now() + 86_400_000,
      });
      const app = await getTestApp();

      const settled = await app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: { authorization: waiter.auth, "Idempotency-Key": nextPaymentKey() },
        payload: paymentPayload(),
      });
      expect(settled.statusCode, settled.body).toBe(201);
      const order = await Order.findOne({ salesInstanceId: staffTabId }).lean<{
        _id: Types.ObjectId;
        orderTaxAmount?: number;
      }>();
      expect(order?.orderTaxAmount).toBe(4);

      // Simulate a line settled through the legacy close path, which also
      // records tip tax on its first line.
      await Order.findByIdAndUpdate(order!._id, { orderTipTaxAmount: 0.18 });

      const voided = await app.inject({
        method: "PATCH",
        url: `/api/v1/orders/${order!._id}/void`,
        headers: { authorization: waiter.auth },
        payload: { reasonCode: "wrongItem" },
      });
      expect(voided.statusCode, voided.body).toBe(200);
      expect(voided.json()).toMatchObject({ billingStatus: "Void" });

      const stored = await Order.findById(order!._id).lean<{
        billingStatus?: string;
        orderTaxAmount?: number;
        orderTipTaxAmount?: number;
      }>();
      expect(stored?.billingStatus).toBe("Void");
      expect(stored?.orderTaxAmount).toBe(0);
      expect(stored?.orderTipTaxAmount).toBe(0);
    });
  });
});
