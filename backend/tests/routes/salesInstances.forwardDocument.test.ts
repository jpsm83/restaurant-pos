/**
 * Manager forwarding of issued paid bills and receipts — role refusal, frozen
 * content, forwarded-copy mark, audit entry, recipient language, and
 * best-effort email dispatch without changing the snapshot or numbering.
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
import AttemptIdempotency from "../../src/models/attemptIdempotency.ts";
import AuditEntry from "../../src/models/auditEntry.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import Company from "../../src/models/company.ts";
import CustomerDocument from "../../src/models/customerDocument.ts";
import DocumentSequence from "../../src/models/documentSequence.ts";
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

type TestActor = { userId: Types.ObjectId; auth: string; role: string };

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
  return { userId, auth, role: "Waiter" };
}

describe("Manager forwarding of issued customer documents", () => {
  let businessId: Types.ObjectId;
  let tableId: Types.ObjectId;
  let burgerId: Types.ObjectId;
  let friesId: Types.ObjectId;
  let manager: TestActor;

  async function makeMember(role: string): Promise<TestActor> {
    const actor = await makeUser();
    actor.role = role;
    await Employee.create({
      businessId,
      userId: actor.userId,
      allEmployeeRoles: [role],
      taxNumber: `EMP-${new Types.ObjectId()}`,
      joinDate: new Date("2024-01-15"),
      vacationDaysPerYear: 20,
      active: true,
      onDuty: true,
    });
    return actor;
  }

  async function request(
    method: "POST" | "PUT" | "GET",
    url: string,
    payload?: Record<string, unknown>,
    actor: TestActor = manager,
    idempotencyKey?: string,
  ) {
    const app = await getTestApp();
    return app.inject({
      method,
      url,
      headers: testRequestHeaders(method, actor.auth, idempotencyKey),
      ...(payload !== undefined ? { payload } : {}),
    });
  }

  async function makePaidTab(options: {
    email?: string;
    billNumberFirst?: boolean;
  } = {}) {
    const tab = await SalesInstance.create({
      businessId,
      salesPointId: tableId,
      dailyReferenceNumber: 1,
      guests: 2,
      salesInstanceStatus: "Occupied",
      openedByUserId: manager.userId,
      openedAsRole: "employee",
      responsibleByUserId: manager.userId,
    });
    const batch = await createTestBatch({
      businessId,
      salesInstanceId: tab._id,
      identificationCode: `BATCH-${tab._id}`,
      sentByUserId: manager.userId,
    });
    await Order.create({
      businessId,
      salesInstanceId: tab._id,
      businessGoodId: burgerId,
      addOns: [friesId],
      batchId: batch._id,
      dailyReferenceNumber: 1,
      billingStatus: "Open",
      orderStatus: "Sent",
      orderGrossPrice: 22,
      orderNetPrice: 22,
      orderCostPrice: 2,
    });
    const billed = await request(
      "POST",
      `/api/v1/salesInstances/${tab._id}/requestBill`,
      {},
    );
    expect(billed.statusCode, billed.body).toBe(200);
    if (options.email) {
      const captured = await request(
        "PUT",
        `/api/v1/salesInstances/${tab._id}/customerReceiptEmail`,
        { email: options.email },
      );
      expect(captured.statusCode, captured.body).toBe(200);
    }
    const settled = await request("POST", "/api/v1/payments", {
      salesInstanceId: tab._id.toString(),
      paymentMethodType: "Cash",
      methodBranch: "Cash",
      amount: billed.json().bill.totalOwed,
    });
    expect(settled.statusCode, settled.body).toBe(201);
    expect(settled.json().salesInstanceClosed).toBe(true);
    return {
      tab,
      bill: billed.json().bill,
      receipt: settled.json().receipt as ICustomerReceipt,
    };
  }

  const forward = (
    salesInstanceId: Types.ObjectId,
    payload: Record<string, unknown>,
    actor: TestActor = manager,
  ) =>
    request(
      "POST",
      `/api/v1/salesInstances/${salesInstanceId}/forward`,
      payload,
      actor,
    );

  beforeEach(async () => {
    vi.restoreAllMocks();
    const owner = await createTestOwnerCompany();
    await Company.findByIdAndUpdate(owner.company._id, {
      legalName: "Test Restaurant LLC",
      taxNumber: "TAX-420",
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
    manager = await makeMember("Manager");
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

  it("forwards an issued paid receipt as a forwarded copy and audits it without changing the snapshot or numbering", async () => {
    const sendSpy = vi.spyOn(emailChannel, "send").mockResolvedValue({
      channel: "email",
      success: true,
      sentCount: 1,
    });
    const { tab, receipt } = await makePaidTab();
    const beforeDocuments = await CustomerDocument.find({
      salesInstanceId: tab._id,
    }).lean();
    const beforeSequences = await DocumentSequence.find({
      businessId,
    }).lean();

    const response = await forward(tab._id, {
      kind: "receipt",
      email: "  Forwarded@Example.COM ",
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({
      salesInstanceId: tab._id.toString(),
      kind: "receipt",
      number: receipt.receiptNumber,
      recipient: "forwarded@example.com",
    });
    expect(JSON.stringify(response.json())).not.toMatch(/linked/i);

    await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1));
    const email = sendSpy.mock.calls[0][0];
    expect(email.to).toBe("forwarded@example.com");
    expect(email.subject).toContain("Test Restaurant");
    expect(email.text).toContain("Forwarded copy");
    expect(email.html).toContain("Forwarded copy");
    expect(email.text).toContain(`Receipt ${receipt.receiptNumber}`);
    expect(email.text).toContain("Test Restaurant LLC");
    expect(email.text).toContain("TAX-420");
    expect(email.text).toContain("Burger");
    expect(email.text).toContain("Fries");
    expect(email.text).toContain("Gluten");
    expect(email.text).toContain("Review us");
    expect(email.text).toContain(receipt.reviewQr.url);

    const auditEntries = await AuditEntry.find({
      "target.id": tab._id,
    }).lean();
    expect(auditEntries).toHaveLength(1);
    expect(auditEntries[0]?.actKind).toBe("customerDocument.forwarded");
    expect(auditEntries[0]?.actorKind).toBe("user");
    expect(String(auditEntries[0]?.actorId)).toBe(manager.userId.toString());
    expect(auditEntries[0]?.target?.kind).toBe("SalesInstance");
    expect(String(auditEntries[0]?.target?.id)).toBe(tab._id.toString());
    expect(String(auditEntries[0]?.businessId)).toBe(businessId.toString());
    expect(auditEntries[0]?.payload).toEqual({
      kind: "receipt",
      number: receipt.receiptNumber,
      recipient: "forwarded@example.com",
    });

    const afterDocuments = await CustomerDocument.find({
      salesInstanceId: tab._id,
    }).lean();
    expect(afterDocuments).toEqual(beforeDocuments);
    expect(await DocumentSequence.find({ businessId }).lean()).toEqual(
      beforeSequences,
    );
    expect(
      await CustomerDocument.countDocuments({ salesInstanceId: tab._id }),
    ).toBe(beforeDocuments.length);
  });

  it("forwards an issued paid bill with its full frozen content and no review block", async () => {
    const sendSpy = vi.spyOn(emailChannel, "send").mockResolvedValue({
      channel: "email",
      success: true,
      sentCount: 1,
    });
    const { tab, bill } = await makePaidTab();

    const response = await forward(tab._id, {
      kind: "bill",
      email: "bill@example.com",
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({
      kind: "bill",
      number: bill.billNumber,
      recipient: "bill@example.com",
    });

    await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1));
    const email = sendSpy.mock.calls[0][0];
    expect(email.subject).toContain("Forwarded copy");
    expect(email.subject).toContain("bill");
    expect(email.text).toContain(`Bill ${bill.billNumber}`);
    expect(email.text).toContain("Forwarded copy");
    expect(email.text).toContain("Test Restaurant LLC");
    expect(email.text).toContain("Burger");
    expect(email.text).toContain("Fries");
    expect(email.text).toContain("Total owed");
    expect(email.text).not.toContain("Review us");
    expect(email.html).not.toContain("Review us");

    const entries = await AuditEntry.find({ "target.id": tab._id }).lean();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.payload).toEqual({
      kind: "bill",
      number: bill.billNumber,
      recipient: "bill@example.com",
    });
  });

  it("refuses employees below manager and unpaid or missing documents without audit or email", async () => {
    const sendSpy = vi.spyOn(emailChannel, "send").mockResolvedValue({
      channel: "email",
      success: true,
      sentCount: 1,
    });
    const { tab } = await makePaidTab();
    const supervisor = await makeMember("Supervisor");
    const waiter = await makeMember("Waiter");

    for (const actor of [supervisor, waiter]) {
      const denied = await forward(
        tab._id,
        { kind: "receipt", email: "guest@example.com" },
        actor,
      );
      expect(denied.statusCode, denied.body).toBe(403);
      expect(isProblemDetails(denied)).toBe(true);
    }

    const openTab = await SalesInstance.create({
      businessId,
      salesPointId: tableId,
      dailyReferenceNumber: 2,
      guests: 2,
      salesInstanceStatus: "Occupied",
      openedByUserId: manager.userId,
      openedAsRole: "employee",
      responsibleByUserId: manager.userId,
    });
    const batch = await createTestBatch({
      businessId,
      salesInstanceId: openTab._id,
      identificationCode: `OPEN-${openTab._id}`,
      sentByUserId: manager.userId,
    });
    await Order.create({
      businessId,
      salesInstanceId: openTab._id,
      businessGoodId: burgerId,
      batchId: batch._id,
      dailyReferenceNumber: 2,
      billingStatus: "Open",
      orderStatus: "Sent",
      orderGrossPrice: 20,
      orderNetPrice: 20,
      orderCostPrice: 2,
    });
    const openBill = await request(
      "POST",
      `/api/v1/salesInstances/${openTab._id}/requestBill`,
      {},
    );
    expect(openBill.statusCode, openBill.body).toBe(200);

    for (const kind of ["bill", "receipt"]) {
      const unpaid = await forward(openTab._id, {
        kind,
        email: "guest@example.com",
      });
      expect(unpaid.statusCode, unpaid.body).toBe(409);
      expect(isProblemDetails(unpaid)).toBe(true);
    }

    const closedWithoutBill = await SalesInstance.create({
      businessId,
      salesPointId: tableId,
      dailyReferenceNumber: 3,
      guests: 2,
      salesInstanceStatus: "Closed",
      openedByUserId: manager.userId,
      openedAsRole: "employee",
      responsibleByUserId: manager.userId,
    });
    const notIssued = await forward(closedWithoutBill._id, {
      kind: "bill",
      email: "guest@example.com",
    });
    expect(notIssued.statusCode, notIssued.body).toBe(409);

    const missing = await forward(new Types.ObjectId(), {
      kind: "receipt",
      email: "guest@example.com",
    });
    expect(missing.statusCode, missing.body).toBe(404);

    const invalid = await forward(tab._id, {
      kind: "receipt",
      email: "not-an-email",
    });
    expect(invalid.statusCode).toBe(400);
    expect(isProblemDetails(invalid)).toBe(true);

    const injected = await forward(tab._id, {
      kind: "receipt",
      email: "guest@example.com",
      number: 99,
    });
    expect(injected.statusCode).toBe(400);

    expect(await AuditEntry.countDocuments({ "target.id": tab._id })).toBe(0);
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it("renders the forwarded copy in a linked User's language and English otherwise", async () => {
    const sendSpy = vi.spyOn(emailChannel, "send").mockResolvedValue({
      channel: "email",
      success: true,
      sentCount: 1,
    });
    await makeUser({
      email: "cliente@example.com",
      languagePreference: "es",
    });
    const { tab, receipt } = await makePaidTab();

    const response = await forward(tab._id, {
      kind: "receipt",
      email: " CLIENTE@Example.com ",
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().recipient).toBe("cliente@example.com");

    await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1));
    const email = sendSpy.mock.calls[0][0];
    expect(email.to).toBe("cliente@example.com");
    expect(email.subject).toMatch(/Copia reenviada/);
    expect(email.subject).toMatch(/Tu recibo de Test Restaurant/);
    expect(email.text).toContain("Copia reenviada");
    expect(email.text).toContain(`Recibo ${receipt.receiptNumber}`);
    expect(email.text).toContain("Valóranos");
    expect(email.html).toContain("Valóranos");

    const unmatched = await forward(tab._id, {
      kind: "receipt",
      email: "otro@example.com",
    });
    expect(unmatched.statusCode, unmatched.body).toBe(200);
    await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(2));
    const english = sendSpy.mock.calls[1][0];
    expect(english.subject).toMatch(/Forwarded copy/);
    expect(english.subject).toMatch(/Your receipt/);
    expect(english.text).toContain("Review us");
  });

  it("keeps the audit entry and success response when email delivery fails", async () => {
    const sendSpy = vi
      .spyOn(emailChannel, "send")
      .mockRejectedValue(new Error("smtp down"));
    const { tab, receipt } = await makePaidTab();

    const response = await forward(tab._id, {
      kind: "receipt",
      email: "guest@example.com",
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().number).toBe(receipt.receiptNumber);
    await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1));

    const entries = await AuditEntry.find({ "target.id": tab._id }).lean();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.actKind).toBe("customerDocument.forwarded");
  });

  it("refuses before sending when the audit entry cannot be appended", async () => {
    const sendSpy = vi.spyOn(emailChannel, "send").mockResolvedValue({
      channel: "email",
      success: true,
      sentCount: 1,
    });
    vi.spyOn(AuditEntry, "create").mockRejectedValueOnce(
      new Error("audit store down"),
    );
    const { tab } = await makePaidTab();

    const response = await forward(tab._id, {
      kind: "receipt",
      email: "guest@example.com",
    });
    expect(response.statusCode).toBe(500);
    expect(isProblemDetails(response)).toBe(true);
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it("requires an Idempotency-Key to forward a document and replays the first forward", async () => {
    const sendSpy = vi.spyOn(emailChannel, "send").mockResolvedValue({
      channel: "email",
      success: true,
      sentCount: 1,
    });
    const { tab } = await makePaidTab();
    const url = `/api/v1/salesInstances/${tab._id}/forward`;
    const payload = { kind: "receipt", email: "retry@example.com" };

    const missingKey = await getTestApp().then((app) =>
      app.inject({
        method: "POST",
        url,
        headers: { authorization: manager.auth },
        payload,
      }),
    );
    expect(missingKey.statusCode).toBe(400);
    expect(isProblemDetails(missingKey)).toBe(true);
    expect(
      await AuditEntry.countDocuments({
        "target.id": tab._id,
        actKind: "customerDocument.forwarded",
      }),
    ).toBe(0);
    expect(sendSpy).not.toHaveBeenCalled();

    const key = "forward-document-retry";
    const first = await request("POST", url, payload, manager, key);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.headers["idempotency-key"]).toBe(key);

    const retry = await request("POST", url, payload, manager, key);
    expect(retry.statusCode, retry.body).toBe(200);
    expect(retry.headers["idempotency-key"]).toBe(key);
    expect(retry.json()).toEqual(first.json());
    expect(
      await AuditEntry.countDocuments({
        "target.id": tab._id,
        actKind: "customerDocument.forwarded",
      }),
    ).toBe(1);
    await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1));

    const different = await request(
      "POST",
      url,
      { kind: "receipt", email: "other@example.com" },
      manager,
      key,
    );
    expect(different.statusCode).toBe(409);
    expect(isProblemDetails(different)).toBe(true);
    expect(
      await AuditEntry.countDocuments({
        "target.id": tab._id,
        actKind: "customerDocument.forwarded",
      }),
    ).toBe(1);
    expect(sendSpy).toHaveBeenCalledTimes(1);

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
    const inFlight = await request("POST", url, payload, manager, key);
    expect(inFlight.statusCode).toBe(409);
    expect(inFlight.json().type).toBe(
      "https://restaurant-pos.app/errors/idempotency-in-progress",
    );
    expect(sendSpy).toHaveBeenCalledTimes(1);
  });

});
