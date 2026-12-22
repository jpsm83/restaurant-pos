/**
 * Captured customer receipt email — strict capture on an open bill, hidden
 * storage, server-side active-User linkage, and best-effort receipt copy at
 * settlement in the linked User's language (English fallback).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Types } from "mongoose";

import { generateTestToken, getTestApp } from "../setup.ts";
import { isProblemDetails } from "../helpers/problemDetails.ts";
import { testRequestHeaders } from "../helpers/idempotency.ts";
import {
  createTestBatch,
  createTestBusiness,
  createTestOwnerCompany,
} from "../helpers/fixtures.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import Company from "../../src/models/company.ts";
import CustomerDocument from "../../src/models/customerDocument.ts";
import Employee from "../../src/models/employee.ts";
import Order from "../../src/models/order.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import SalesPoint from "../../src/models/salesPoint.ts";
import User from "../../src/models/user.ts";
import emailChannel from "../../src/communications/channels/emailChannel.ts";
import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";

const validAddress = {
  country: "USA",
  state: "CA",
  city: "Los Angeles",
  street: "Main St",
  buildingNumber: "123",
  postCode: "90001",
};

type TestActor = { userId: Types.ObjectId; auth: string };

async function makeUser(options: {
  email?: string;
  languagePreference?: "en" | "es";
  deleted?: boolean;
} = {}): Promise<TestActor> {
  const userId = new Types.ObjectId();
  const email = options.email ?? `user-${userId}@test.com`;
  await User.create({
    _id: userId,
    personalDetails: { email, firstName: "Test", lastName: "User" },
    ...(options.languagePreference
      ? { languagePreference: options.languagePreference }
      : {}),
    ...(options.deleted ? { deleted: true } : {}),
  });
  const auth = await generateTestToken({
    id: userId.toString(),
    email,
    type: "user",
    role: "Customer",
  });
  return { userId, auth };
}

describe("Customer receipt email capture and copy", () => {
  let businessId: Types.ObjectId;
  let tableId: Types.ObjectId;
  let burgerId: Types.ObjectId;
  let friesId: Types.ObjectId;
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
      responsibleByUserId?: Types.ObjectId;
      billNumber?: number;
    } = {},
  ) {
    return SalesInstance.create({
      businessId,
      salesPointId: tableId,
      dailyReferenceNumber: 1,
      guests: 2,
      salesInstanceStatus: overrides.salesInstanceStatus ?? "Occupied",
      openedByUserId: overrides.responsibleByUserId ?? waiter.userId,
      openedAsRole: overrides.openedAsRole ?? "employee",
      responsibleByUserId:
        overrides.responsibleByUserId ?? waiter.userId,
      ...(overrides.billNumber !== undefined
        ? { billNumber: overrides.billNumber }
        : {}),
    });
  }

  async function createOrder(params: {
    salesInstanceId: Types.ObjectId;
    batchId: Types.ObjectId;
    goodId?: Types.ObjectId;
    addOns?: Types.ObjectId[];
    net?: number;
    billingStatus?: string;
    components?: Array<{
      businessGoodId: Types.ObjectId;
      sellingPrice: number;
      taxCategory?: string;
    }>;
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
      orderGrossPrice: params.net ?? 10,
      orderNetPrice: params.net ?? 10,
      orderCostPrice: 2,
    });
  }

  async function makeBilledTab() {
    const tab = await createStaffTab();
    const batch = await createTestBatch({
      businessId,
      salesInstanceId: tab._id,
      identificationCode: `BATCH-${tab._id}`,
      sentByUserId: waiter.userId,
    });
    await createOrder({
      salesInstanceId: tab._id,
      batchId: batch._id,
      goodId: burgerId,
      addOns: [friesId],
      net: 22,
    });
    const response = await requestBill(tab._id);
    expect(response.statusCode, response.body).toBe(200);
    return tab;
  }

  const requestBill = (salesInstanceId: Types.ObjectId) =>
    request("POST", `/api/v1/salesInstances/${salesInstanceId}/requestBill`, {});

  const putEmail = (
    salesInstanceId: Types.ObjectId,
    payload: Record<string, unknown>,
    actor: TestActor = waiter,
  ) =>
    request(
      "PUT",
      `/api/v1/salesInstances/${salesInstanceId}/customerReceiptEmail`,
      payload,
      actor,
    );

  async function request(
    method: "POST" | "PUT" | "GET",
    url: string,
    payload?: Record<string, unknown>,
    actor: TestActor = waiter,
  ) {
    const app = await getTestApp();
    return app.inject({
      method,
      url,
      headers: testRequestHeaders(method, actor.auth),
      ...(payload !== undefined ? { payload } : {}),
    });
  }

  async function settle(
    salesInstanceId: Types.ObjectId,
    amount = 22,
  ) {
    return request("POST", "/api/v1/payments", {
      salesInstanceId: salesInstanceId.toString(),
      paymentMethodType: "Cash",
      methodBranch: "Cash",
      amount,
    });
  }

  async function readStoredEmail(salesInstanceId: Types.ObjectId) {
    const stored = await SalesInstance.findById(salesInstanceId)
      .select("+customerReceiptEmail")
      .lean<{ customerReceiptEmail?: string }>();
    return stored?.customerReceiptEmail;
  }

  beforeEach(async () => {
    vi.restoreAllMocks();
    const owner = await createTestOwnerCompany();
    await Company.findByIdAndUpdate(owner.company._id, {
      legalName: "Test Restaurant LLC",
      taxNumber: "TAX-419",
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
      qrCode: "e".repeat(64),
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
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("saves, normalizes, updates, clears, and hides the optional email", async () => {
    const tab = await makeBilledTab();

    const saved = await putEmail(tab._id, {
      email: "  Guest@Example.COM ",
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toMatchObject({
      salesInstanceId: tab._id.toString(),
      customerReceiptEmail: "guest@example.com",
    });
    expect(saved.json()).not.toHaveProperty("linkedUserId");
    expect(saved.json()).not.toHaveProperty("accountMatch");
    expect(await readStoredEmail(tab._id)).toBe("guest@example.com");

    const resaved = await putEmail(tab._id, {
      email: "guest@example.com",
    });
    expect(resaved.statusCode, resaved.body).toBe(200);

    const genericRead = await request(
      "GET",
      `/api/v1/salesInstances/${tab._id}`,
    );
    expect(genericRead.statusCode, genericRead.body).toBe(200);
    expect(genericRead.json()).not.toHaveProperty("customerReceiptEmail");
    expect(JSON.stringify(genericRead.json())).not.toContain(
      "guest@example.com",
    );

    const billRead = await request(
      "GET",
      `/api/v1/salesInstances/${tab._id}/bill`,
    );
    expect(billRead.statusCode, billRead.body).toBe(200);
    expect(JSON.stringify(billRead.json())).not.toContain("guest@example.com");

    const updated = await putEmail(tab._id, {
      email: "second@example.com",
    });
    expect(updated.statusCode, updated.body).toBe(200);
    expect(await readStoredEmail(tab._id)).toBe("second@example.com");

    const cleared = await putEmail(tab._id, { email: null });
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect(cleared.json().customerReceiptEmail).toBeNull();
    expect(await readStoredEmail(tab._id)).toBeUndefined();
  });

  it("repeats customer receipt email capture without a key", async () => {
    const tab = await makeBilledTab();
    const app = await getTestApp();
    const save = () =>
      app.inject({
        method: "PUT",
        url: `/api/v1/salesInstances/${tab._id}/customerReceiptEmail`,
        headers: { authorization: waiter.auth },
        payload: { email: "repeat@example.com" },
      });

    const first = await save();
    expect(first.statusCode, first.body).toBe(200);
    const repeat = await save();
    expect(repeat.statusCode, repeat.body).toBe(200);
    expect(repeat.json().customerReceiptEmail).toBe("repeat@example.com");
    expect(await readStoredEmail(tab._id)).toBe("repeat@example.com");
  });

  it("rejects invalid emails and client-owned identity or snapshot fields", async () => {
    const tab = await makeBilledTab();

    const invalid = await putEmail(tab._id, { email: "not-an-email" });
    expect(invalid.statusCode).toBe(400);
    expect(isProblemDetails(invalid)).toBe(true);
    expect(await readStoredEmail(tab._id)).toBeUndefined();

    for (const extra of [
      { linkedUserId: new Types.ObjectId().toString() },
      { accountMatch: true },
      { billNumber: 99 },
      { receiptNumber: 1 },
      { snapshot: { totalOwed: 0 } },
    ]) {
      const rejected = await putEmail(tab._id, {
        email: "guest@example.com",
        ...extra,
      });
      expect(rejected.statusCode, JSON.stringify(extra)).toBe(400);
      expect(isProblemDetails(rejected)).toBe(true);
    }
    expect(await readStoredEmail(tab._id)).toBeUndefined();
  });

  it("requires an on-duty employee, an open staff tab, and an issued bill", async () => {
    const unbilled = await createStaffTab();
    const beforeBill = await putEmail(unbilled._id, {
      email: "guest@example.com",
    });
    expect(beforeBill.statusCode).toBe(409);
    expect(isProblemDetails(beforeBill)).toBe(true);

    const closed = await createStaffTab({
      salesInstanceStatus: "Closed",
      billNumber: 1,
    });
    const closedResponse = await putEmail(closed._id, {
      email: "guest@example.com",
    });
    expect(closedResponse.statusCode).toBe(409);

    const billed = await makeBilledTab();
    const offDuty = await makeMember(false);
    const forbidden = await putEmail(
      billed._id,
      { email: "guest@example.com" },
      offDuty,
    );
    expect(forbidden.statusCode).toBe(403);
    expect(await readStoredEmail(billed._id)).toBeUndefined();
  });

  it("emails the frozen receipt copy in English when unmatched and creates no account", async () => {
    const sendSpy = vi.spyOn(emailChannel, "send").mockResolvedValue({
      channel: "email",
      success: true,
      sentCount: 1,
    });
    const tab = await makeBilledTab();
    const captured = await putEmail(tab._id, {
      email: "guest@example.com",
    });
    expect(captured.statusCode, captured.body).toBe(200);

    const settled = await settle(tab._id, 22);
    expect(settled.statusCode, settled.body).toBe(201);
    expect(settled.json().salesInstanceClosed).toBe(true);
    const receipt = settled.json().receipt as ICustomerReceipt;
    expect(JSON.stringify(settled.json())).not.toMatch(/linked/i);

    await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1));
    const email = sendSpy.mock.calls[0][0];
    expect(email.to).toBe("guest@example.com");
    expect(email.displayName).toBe("Test Restaurant");
    expect(email.subject).toContain("Test Restaurant");
    expect(email.subject).not.toMatch(/recibo/i);
    expect(email.text).toContain("Test Restaurant");
    expect(email.text).toContain("Test Restaurant LLC");
    expect(email.text).toContain("TAX-419");
    expect(email.text).toContain("Receipt");
    expect(email.text).toContain("Burger");
    expect(email.text).toContain("Fries");
    expect(email.text).toContain("Gluten");
    expect(email.text).toContain("Review us");
    expect(email.text).toContain(receipt.reviewQr.url);
    expect(email.html).toContain("Review us");
    expect(email.html).toContain(receipt.reviewQr.qrDataUrl);
    expect(email.html).toContain("Test Restaurant LLC");

    expect(
      await User.countDocuments({ "personalDetails.email": "guest@example.com" }),
    ).toBe(0);
    const storedReceipt = await CustomerDocument.findOne({
      salesInstanceId: tab._id,
      kind: "receipt",
      status: "active",
    })
      .select("+linkedUserId")
      .lean<{ linkedUserId?: Types.ObjectId }>();
    expect(storedReceipt?.linkedUserId).toBeUndefined();
  });

  it("links an active matching User server-side and sends the receipt in their language", async () => {
    const customer = await makeUser({
      email: "cliente@example.com",
      languagePreference: "es",
    });
    const sendSpy = vi.spyOn(emailChannel, "send").mockResolvedValue({
      channel: "email",
      success: true,
      sentCount: 1,
    });
    const tab = await makeBilledTab();
    const captured = await putEmail(tab._id, {
      email: " CLIENTE@Example.com ",
    });
    expect(captured.statusCode, captured.body).toBe(200);

    const settled = await settle(tab._id, 22);
    expect(settled.statusCode, settled.body).toBe(201);
    expect(JSON.stringify(settled.json())).not.toContain(
      customer.userId.toString(),
    );
    expect(settled.json()).not.toHaveProperty("linkedUserId");
    expect(settled.json()).not.toHaveProperty("accountMatch");

    await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1));
    const email = sendSpy.mock.calls[0][0];
    expect(email.to).toBe("cliente@example.com");
    expect(email.subject).toMatch(/recibo/i);
    expect(email.text).toContain("Valóranos");
    expect(email.text).toContain("Test Restaurant");
    expect(email.html).toContain("Valóranos");

    const hiddenReceipt = await CustomerDocument.findOne({
      salesInstanceId: tab._id,
      kind: "receipt",
      status: "active",
    }).lean<{ linkedUserId?: Types.ObjectId }>();
    expect(hiddenReceipt?.linkedUserId).toBeUndefined();
    const storedReceipt = await CustomerDocument.findOne({
      salesInstanceId: tab._id,
      kind: "receipt",
      status: "active",
    })
      .select("+linkedUserId")
      .lean<{ linkedUserId?: Types.ObjectId }>();
    expect(String(storedReceipt?.linkedUserId)).toBe(
      customer.userId.toString(),
    );
    expect(
      await User.countDocuments({ "personalDetails.email": "cliente@example.com" }),
    ).toBe(1);
  });

  it("does not link a soft-deleted User and falls back to English", async () => {
    const deleted = await makeUser({
      email: "deleted@example.com",
      languagePreference: "es",
      deleted: true,
    });
    const sendSpy = vi.spyOn(emailChannel, "send").mockResolvedValue({
      channel: "email",
      success: true,
      sentCount: 1,
    });
    const tab = await makeBilledTab();
    await putEmail(tab._id, { email: "deleted@example.com" });
    const settled = await settle(tab._id, 22);
    expect(settled.statusCode, settled.body).toBe(201);

    await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1));
    expect(sendSpy.mock.calls[0][0].subject).not.toMatch(/recibo/i);
    expect(sendSpy.mock.calls[0][0].text).toContain("Review us");
    const storedReceipt = await CustomerDocument.findOne({
      salesInstanceId: tab._id,
      kind: "receipt",
      status: "active",
    })
      .select("+linkedUserId")
      .lean<{ linkedUserId?: Types.ObjectId }>();
    expect(storedReceipt?.linkedUserId).toBeUndefined();
    expect(String(deleted.userId)).not.toBe(
      String(storedReceipt?.linkedUserId),
    );
  });

  it("never blocks settlement or zero-owed close when email delivery fails", async () => {
    const sendSpy = vi
      .spyOn(emailChannel, "send")
      .mockRejectedValue(new Error("smtp down"));
    const tab = await makeBilledTab();
    await putEmail(tab._id, { email: "guest@example.com" });

    const settled = await settle(tab._id, 22);
    expect(settled.statusCode, settled.body).toBe(201);
    expect(settled.json().salesInstanceClosed).toBe(true);
    await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1));

    const zeroTab = await createStaffTab();
    const batch = await createTestBatch({
      businessId,
      salesInstanceId: zeroTab._id,
      identificationCode: `ZERO-${zeroTab._id}`,
      sentByUserId: waiter.userId,
    });
    await createOrder({
      salesInstanceId: zeroTab._id,
      batchId: batch._id,
      goodId: burgerId,
      net: 10,
      billingStatus: "Invitation",
    });
    const bill = await requestBill(zeroTab._id);
    expect(bill.statusCode, bill.body).toBe(200);
    await putEmail(zeroTab._id, { email: "zero@example.com" });
    const closed = await request(
      "POST",
      `/api/v1/salesInstances/${zeroTab._id}/closeZeroOwedBill`,
      {},
    );
    expect(closed.statusCode, closed.body).toBe(200);
    expect(closed.json().receipt).toBeTruthy();
    await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(2));
    expect(sendSpy.mock.calls[1][0].to).toBe("zero@example.com");
  });

  it("sends the receipt copy only when the bill is fully settled", async () => {
    const sendSpy = vi.spyOn(emailChannel, "send").mockResolvedValue({
      channel: "email",
      success: true,
      sentCount: 1,
    });
    const tab = await makeBilledTab();
    await putEmail(tab._id, { email: "partial@example.com" });

    const partial = await settle(tab._id, 10);
    expect(partial.statusCode, partial.body).toBe(201);
    expect(partial.json().salesInstanceClosed).toBe(false);
    expect(partial.json()).not.toHaveProperty("receipt");
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(sendSpy).not.toHaveBeenCalled();

    const covered = await settle(tab._id, 12);
    expect(covered.statusCode, covered.body).toBe(201);
    expect(covered.json().salesInstanceClosed).toBe(true);
    await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1));
    expect(sendSpy.mock.calls[0][0].to).toBe("partial@example.com");
  });

  it("sends no receipt copy when settlement rolls back after email lookup", async () => {
    const sendSpy = vi.spyOn(emailChannel, "send").mockResolvedValue({
      channel: "email",
      success: true,
      sentCount: 1,
    });
    const insertSpy = vi
      .spyOn(CustomerDocument, "insertMany")
      .mockRejectedValueOnce(new Error("receipt snapshot write failed"));
    const tab = await makeBilledTab();
    await putEmail(tab._id, { email: "rollback@example.com" });

    const failed = await settle(tab._id, 22);
    expect(failed.statusCode, failed.body).toBe(500);
    expect(insertSpy).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(sendSpy).not.toHaveBeenCalled();
    expect(
      (await SalesInstance.findById(tab._id))?.salesInstanceStatus,
    ).not.toBe("Closed");
    expect(
      await CustomerDocument.countDocuments({ salesInstanceId: tab._id }),
    ).toBe(0);
  });

  it("sends no email when no customer email was captured", async () => {
    const sendSpy = vi.spyOn(emailChannel, "send").mockResolvedValue({
      channel: "email",
      success: true,
      sentCount: 1,
    });
    const tab = await makeBilledTab();
    const settled = await settle(tab._id, 22);
    expect(settled.statusCode, settled.body).toBe(201);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(sendSpy).not.toHaveBeenCalled();
  });
});
