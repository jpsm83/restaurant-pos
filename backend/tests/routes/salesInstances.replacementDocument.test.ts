/**
 * Replacement document identity on reopened-day amendments.
 *
 * When a closed work day is reopened and an issued bill/receipt is affected by
 * a line amendment, new numbers are allocated from the respective sequences,
 * the new active snapshots state the number they supersede, and the prior
 * snapshots stay on file marked superseded.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { Types } from "mongoose";

import { generateTestToken, getTestApp } from "../setup.ts";
import { isProblemDetails } from "../helpers/problemDetails.ts";
import {
  createTestBatch,
  createTestBusiness,
  createTestOwnerCompany,
} from "../helpers/fixtures.ts";
import AuditEntry from "../../src/models/auditEntry.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import Company from "../../src/models/company.ts";
import CustomerDocument from "../../src/models/customerDocument.ts";
import DailySalesReport from "../../src/models/dailySalesReport.ts";
import DocumentSequence from "../../src/models/documentSequence.ts";
import Employee from "../../src/models/employee.ts";
import Order from "../../src/models/order.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import SalesPoint from "../../src/models/salesPoint.ts";
import User from "../../src/models/user.ts";
import type { ICustomerBill } from "restaurant-pos-packages/interfaces/ICustomerBill";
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

describe("Replacement document identity on reopened-day amendments", () => {
  let businessId: Types.ObjectId;
  let tableId: Types.ObjectId;
  let saladId: Types.ObjectId;
  let manager: TestActor;

  async function makeManager(): Promise<TestActor> {
    const actor = await makeUser();
    await Employee.create({
      businessId,
      userId: actor.userId,
      allEmployeeRoles: ["Manager"],
      taxNumber: `EMP-${new Types.ObjectId()}`,
      joinDate: new Date("2024-01-15"),
      vacationDaysPerYear: 20,
      active: true,
      onDuty: true,
    });
    return actor;
  }

  const inject = (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    url: string,
    payload?: Record<string, unknown>,
    actor: TestActor = manager,
  ) =>
    getTestApp().then((app) =>
      app.inject({
        method,
        url,
        headers: {
          authorization: actor.auth,
          ...(url === "/api/v1/payments"
            ? { "Idempotency-Key": new Types.ObjectId().toString() }
            : {}),
        },
        ...(payload !== undefined ? { payload } : {}),
      }),
    );

  async function createBilledAndSettledTab(amounts: number[] = [10]) {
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
    const orders = [];
    for (const [index, net] of amounts.entries()) {
      orders.push(
        await Order.create({
          businessId,
          salesInstanceId: tab._id,
          businessGoodId: saladId,
          batchId: batch._id,
          dailyReferenceNumber: 1,
          billingStatus: "Open",
          orderStatus: "Sent",
          orderGrossPrice: net,
          orderNetPrice: net,
          orderCostPrice: 2,
          createdByUserId: manager.userId,
        }),
      );
    }
    const billed = await inject(
      "POST",
      `/api/v1/salesInstances/${tab._id}/requestBill`,
      {},
    );
    expect(billed.statusCode, billed.body).toBe(200);
    const total = amounts.reduce((sum, amount) => sum + amount, 0);
    const settled = await inject("POST", "/api/v1/payments", {
      salesInstanceId: tab._id.toString(),
      paymentMethodType: "Cash",
      methodBranch: "Cash",
      amount: total,
    });
    expect(settled.statusCode, settled.body).toBe(201);
    expect(settled.json().salesInstanceClosed).toBe(true);
    return {
      tab,
      orders,
      orderIds: orders.map((order) => order._id as Types.ObjectId),
      receipt: settled.json().receipt as ICustomerReceipt,
    };
  }

  async function reopenDay(report?: Record<string, unknown>) {
    await DailySalesReport.create({
      businessId,
      dailyReferenceNumber: 1,
      isDailyReportOpen: true,
      previouslyClosed: true,
      timeCountdownToClose: Date.now() + 86_400_000,
      ...report,
    });
  }

  beforeEach(async () => {
    const owner = await createTestOwnerCompany();
    await Company.findByIdAndUpdate(owner.company._id, {
      legalName: "Test Restaurant LLC",
      taxNumber: "TAX-421",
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
    manager = await makeManager();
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

  it("replaces bill and receipt with new numbers that supersede the prior active numbers on a reopened-day invitation", async () => {
    const { tab, orderIds, receipt } = await createBilledAndSettledTab();
    await reopenDay({
      employeesDailySalesReport: [
        {
          userId: manager.userId,
          totalSalesBeforeAdjustments: 10,
          totalNetPaidAmount: 10,
          totalCostOfGoodsSold: 2,
          soldGoods: [
            { businessGoodId: saladId, quantity: 1, totalPrice: 10, totalCostPrice: 2 },
          ],
        },
      ],
    });

    const amended = await inject(
      "PATCH",
      `/api/v1/orders/${orderIds[0]}/invitation`,
      { reasonCode: "vipMarketing" },
    );
    expect(amended.statusCode, amended.body).toBe(200);

    const instance = await SalesInstance.findById(tab._id)
      .select("billNumber receiptNumber edited")
      .lean();
    expect(instance).toMatchObject({
      billNumber: 2,
      receiptNumber: 2,
      edited: true,
    });

    const billRead = await inject(
      "GET",
      `/api/v1/salesInstances/${tab._id}/bill`,
    );
    expect(billRead.statusCode, billRead.body).toBe(200);
    expect(billRead.json()).toMatchObject({
      copyKind: "reprint",
      billNumber: 2,
      supersedesNumber: 1,
      lines: [
        expect.objectContaining({
          billingStatus: "Invitation",
          uncharged: true,
        }),
      ],
    });

    const receiptRead = await inject(
      "GET",
      `/api/v1/salesInstances/${tab._id}/receipt`,
    );
    expect(receiptRead.statusCode, receiptRead.body).toBe(200);
    expect(receiptRead.json()).toMatchObject({
      copyKind: "reprint",
      receiptNumber: 2,
      billNumber: 2,
      supersedesNumber: 1,
      lines: [
        expect.objectContaining({
          billingStatus: "Invitation",
          uncharged: true,
        }),
      ],
    });
    expect(receiptRead.json().reviewQr.token).not.toBe(receipt.reviewQr.token);

    const currentBillVersion = await inject(
      "GET",
      `/api/v1/salesInstances/${tab._id}/documents/bill/2`,
    );
    expect(currentBillVersion.statusCode, currentBillVersion.body).toBe(200);
    expect(currentBillVersion.json()).toMatchObject({
      kind: "bill",
      number: 2,
      status: "active",
      supersedesNumber: 1,
      body: {
        copyKind: "reprint",
        billNumber: 2,
        supersedesNumber: 1,
      },
    });
    const oldBillVersion = await inject(
      "GET",
      `/api/v1/salesInstances/${tab._id}/documents/bill/1`,
    );
    expect(oldBillVersion.statusCode, oldBillVersion.body).toBe(200);
    expect(oldBillVersion.json()).toMatchObject({
      kind: "bill",
      number: 1,
      status: "superseded",
      supersededByNumber: 2,
      body: {
        copyKind: "reprint",
        billNumber: 1,
        lines: [
          expect.objectContaining({
            billingStatus: "Paid",
            uncharged: false,
          }),
        ],
      },
    });
    expect(oldBillVersion.json().supersedesNumber).toBeUndefined();
    expect(oldBillVersion.json().body.supersedesNumber).toBeUndefined();

    const oldReceiptVersion = await inject(
      "GET",
      `/api/v1/salesInstances/${tab._id}/documents/receipt/1`,
    );
    expect(oldReceiptVersion.statusCode, oldReceiptVersion.body).toBe(200);
    expect(oldReceiptVersion.json()).toMatchObject({
      kind: "receipt",
      number: 1,
      status: "superseded",
      supersededByNumber: 2,
      body: {
        copyKind: "reprint",
        receiptNumber: 1,
        billNumber: 1,
        reviewQr: { token: receipt.reviewQr.token },
      },
    });
    const currentReceiptVersion = await inject(
      "GET",
      `/api/v1/salesInstances/${tab._id}/documents/receipt/2`,
    );
    expect(currentReceiptVersion.statusCode, currentReceiptVersion.body).toBe(
      200,
    );
    expect(currentReceiptVersion.json()).toMatchObject({
      kind: "receipt",
      number: 2,
      status: "active",
      supersedesNumber: 1,
      body: {
        copyKind: "reprint",
        receiptNumber: 2,
        billNumber: 2,
        supersedesNumber: 1,
      },
    });

    const missingVersion = await inject(
      "GET",
      `/api/v1/salesInstances/${tab._id}/documents/receipt/99`,
    );
    expect(missingVersion.statusCode).toBe(404);

    const documents = await CustomerDocument.find({
      salesInstanceId: tab._id,
    })
      .sort({ kind: 1, number: 1 })
      .lean<
        Array<{
          kind: string;
          number: number;
          status: string;
          supersedesNumber?: number;
          supersededByNumber?: number;
          body: ICustomerBill | ICustomerReceipt;
        }>
      >();
    expect(
      documents.map(
        (doc) =>
          `${doc.kind}:${doc.number}:${doc.status}:super=${doc.supersedesNumber ?? "-"}:by=${doc.supersededByNumber ?? "-"}`,
      ),
    ).toEqual([
      "bill:1:superseded:super=-:by=2",
      "bill:2:active:super=1:by=-",
      "receipt:1:superseded:super=-:by=2",
      "receipt:2:active:super=1:by=-",
    ]);
    const oldBill = documents.find(
      (doc) => doc.kind === "bill" && doc.number === 1,
    );
    expect(oldBill?.body).toMatchObject({
      billNumber: 1,
      copyKind: "reprint",
    });
    expect("supersedesNumber" in (oldBill?.body ?? {})).toBe(false);
    const oldReceipt = documents.find(
      (doc) => doc.kind === "receipt" && doc.number === 1,
    );
    expect(oldReceipt?.body).toMatchObject({
      receiptNumber: 1,
      billNumber: 1,
      reviewQr: { token: receipt.reviewQr.token },
    });

    const sequences = await DocumentSequence.find({ businessId })
      .sort({ kind: 1 })
      .lean();
    expect(sequences.map((row) => `${row.kind}:${row.lastNumber}`)).toEqual([
      "bill:2",
      "receipt:2",
    ]);
  });

  it("chains supersession across repeated reopened-day amendments without rewriting prior snapshots", async () => {
    const { tab, orderIds, receipt } = await createBilledAndSettledTab([10, 20]);
    await reopenDay();

    const first = await inject(
      "PATCH",
      `/api/v1/orders/${orderIds[0]}/invitation`,
      { reasonCode: "vipMarketing" },
    );
    expect(first.statusCode, first.body).toBe(200);

    const second = await inject(
      "DELETE",
      `/api/v1/orders/${orderIds[1]}`,
    );
    expect(second.statusCode, second.body).toBe(204);

    const billRead = await inject(
      "GET",
      `/api/v1/salesInstances/${tab._id}/bill`,
    );
    expect(billRead.statusCode, billRead.body).toBe(200);
    expect(billRead.json()).toMatchObject({
      billNumber: 3,
      supersedesNumber: 2,
      lines: [
        expect.objectContaining({
          billingStatus: "Invitation",
          uncharged: true,
        }),
      ],
    });
    expect(billRead.json().lines).toHaveLength(1);

    const receiptRead = await inject(
      "GET",
      `/api/v1/salesInstances/${tab._id}/receipt`,
    );
    expect(receiptRead.statusCode, receiptRead.body).toBe(200);
    expect(receiptRead.json()).toMatchObject({
      receiptNumber: 3,
      billNumber: 3,
      supersedesNumber: 2,
      lines: [
        expect.objectContaining({
          billingStatus: "Invitation",
          uncharged: true,
        }),
      ],
    });
    expect(receiptRead.json().reviewQr.token).not.toBe(receipt.reviewQr.token);

    const documents = await CustomerDocument.find({
      salesInstanceId: tab._id,
    })
      .sort({ kind: 1, number: 1 })
      .lean<
        Array<{
          kind: string;
          number: number;
          status: string;
          supersedesNumber?: number;
          supersededByNumber?: number;
          body: ICustomerBill | ICustomerReceipt;
        }>
      >();
    expect(
      documents.map(
        (doc) =>
          `${doc.kind}:${doc.number}:${doc.status}:super=${doc.supersedesNumber ?? "-"}:by=${doc.supersededByNumber ?? "-"}`,
      ),
    ).toEqual([
      "bill:1:superseded:super=-:by=2",
      "bill:2:superseded:super=1:by=3",
      "bill:3:active:super=2:by=-",
      "receipt:1:superseded:super=-:by=2",
      "receipt:2:superseded:super=1:by=3",
      "receipt:3:active:super=2:by=-",
    ]);

    // Original and first replacement snapshots keep their own frozen bodies.
    const bill1 = documents.find(
      (doc) => doc.kind === "bill" && doc.number === 1,
    ) as { body: ICustomerBill };
    expect(bill1.body.lines).toHaveLength(2);
    expect(bill1.body.lines.every((line) => line.billingStatus === "Paid")).toBe(
      true,
    );
    const bill2 = documents.find(
      (doc) => doc.kind === "bill" && doc.number === 2,
    ) as { supersedesNumber?: number; body: ICustomerBill };
    expect(bill2.supersedesNumber).toBe(1);
    expect(bill2.body.lines).toHaveLength(2);
    expect(bill2.body.lines[0]?.billingStatus).toBe("Invitation");
    expect(bill2.body.lines[1]?.billingStatus).toBe("Paid");
    const receipt2 = documents.find(
      (doc) => doc.kind === "receipt" && doc.number === 2,
    ) as { supersedesNumber?: number; body: ICustomerReceipt };
    expect(receipt2.supersedesNumber).toBe(1);
    expect(receipt2.body.lines).toHaveLength(2);

    const instance = await SalesInstance.findById(tab._id)
      .select("billNumber receiptNumber")
      .lean();
    expect(instance).toMatchObject({ billNumber: 3, receiptNumber: 3 });
  });

  it("replaces issued documents on a reopened-day manual discount of an open line", async () => {
    const { tab, orderIds } = await createBilledAndSettledTab();
    await Order.updateOne(
      { _id: orderIds[0] },
      { $set: { billingStatus: "Open" } },
    );
    await reopenDay();

    const discounted = await inject(
      "PATCH",
      `/api/v1/orders/${orderIds[0]}/manual-discount`,
      { discountPercentage: 10, reasonCode: "guestRecovery" },
    );
    expect(discounted.statusCode, discounted.body).toBe(200);

    const billRead = await inject(
      "GET",
      `/api/v1/salesInstances/${tab._id}/bill`,
    );
    expect(billRead.statusCode, billRead.body).toBe(200);
    expect(billRead.json()).toMatchObject({
      billNumber: 2,
      supersedesNumber: 1,
      lines: [
        expect.objectContaining({
          netAmount: 9,
          manualDiscountPercentage: 10,
        }),
      ],
    });

    const receiptRead = await inject(
      "GET",
      `/api/v1/salesInstances/${tab._id}/receipt`,
    );
    expect(receiptRead.statusCode, receiptRead.body).toBe(200);
    expect(receiptRead.json()).toMatchObject({
      receiptNumber: 2,
      billNumber: 2,
      supersedesNumber: 1,
    });

    const sequences = await DocumentSequence.find({ businessId })
      .sort({ kind: 1 })
      .lean();
    expect(sequences.map((row) => `${row.kind}:${row.lastNumber}`)).toEqual([
      "bill:2",
      "receipt:2",
    ]);
  });

  it("replaces only the receipt when the settled tab never issued a bill", async () => {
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
    const order = await Order.create({
      businessId,
      salesInstanceId: tab._id,
      businessGoodId: saladId,
      batchId: batch._id,
      dailyReferenceNumber: 1,
      billingStatus: "Invitation",
      orderStatus: "Sent",
      orderGrossPrice: 10,
      orderNetPrice: 10,
      orderCostPrice: 2,
      createdByUserId: manager.userId,
    });
    const closed = await inject(
      "POST",
      `/api/v1/salesInstances/${tab._id}/closeZeroOwedBill`,
      {},
    );
    expect(closed.statusCode, closed.body).toBe(200);
    expect(closed.json().receipt.receiptNumber).toBe(1);
    expect(closed.json().receipt.billNumber).toBeUndefined();
    await reopenDay();

    const cancelled = await inject("DELETE", `/api/v1/orders/${order._id}`);
    expect(cancelled.statusCode, cancelled.body).toBe(204);

    const receiptRead = await inject(
      "GET",
      `/api/v1/salesInstances/${tab._id}/receipt`,
    );
    expect(receiptRead.statusCode, receiptRead.body).toBe(200);
    expect(receiptRead.json()).toMatchObject({
      receiptNumber: 2,
      supersedesNumber: 1,
      lines: [],
    });
    expect(receiptRead.json().billNumber).toBeUndefined();

    const instance = await SalesInstance.findById(tab._id)
      .select("billNumber receiptNumber")
      .lean();
    expect(instance?.billNumber).toBeUndefined();
    expect(instance?.receiptNumber).toBe(2);
    const sequences = await DocumentSequence.find({ businessId }).lean();
    expect(sequences.map((row) => `${row.kind}:${row.lastNumber}`)).toEqual([
      "receipt:2",
    ]);
    const documents = await CustomerDocument.find({
      salesInstanceId: tab._id,
    })
      .sort({ number: 1 })
      .lean();
    expect(
      documents.map((doc) => `${doc.kind}:${doc.number}:${doc.status}`),
    ).toEqual(["receipt:1:superseded", "receipt:2:active"]);
  });

  it("does not replace issued documents on a non-reopened edit window", async () => {
    const { tab, orderIds } = await createBilledAndSettledTab();
    await Order.updateOne(
      { _id: orderIds[0] },
      { $set: { billingStatus: "Open" } },
    );
    await reopenDay({ previouslyClosed: false });

    const discounted = await inject(
      "PATCH",
      `/api/v1/orders/${orderIds[0]}/manual-discount`,
      { discountPercentage: 10, reasonCode: "guestRecovery" },
    );
    expect(discounted.statusCode, discounted.body).toBe(200);

    const instance = await SalesInstance.findById(tab._id)
      .select("billNumber receiptNumber edited")
      .lean();
    expect(instance).toMatchObject({
      billNumber: 1,
      receiptNumber: 1,
    });
    expect(instance?.edited).not.toBe(true);
    const report = await DailySalesReport.findOne({
      businessId,
      dailyReferenceNumber: 1,
    }).lean();
    expect(report?.edited).not.toBe(true);

    const documents = await CustomerDocument.find({
      salesInstanceId: tab._id,
    })
      .sort({ kind: 1, number: 1 })
      .lean();
    expect(
      documents.map((doc) => `${doc.kind}:${doc.number}:${doc.status}`),
    ).toEqual(["bill:1:active", "receipt:1:active"]);
    const sequences = await DocumentSequence.find({ businessId })
      .sort({ kind: 1 })
      .lean();
    expect(sequences.map((row) => `${row.kind}:${row.lastNumber}`)).toEqual([
      "bill:1",
      "receipt:1",
    ]);

    const billRead = await inject(
      "GET",
      `/api/v1/salesInstances/${tab._id}/bill`,
    );
    expect(billRead.statusCode, billRead.body).toBe(200);
    expect(billRead.json().billNumber).toBe(1);
    expect(billRead.json().supersedesNumber).toBeUndefined();
  });

  it("rolls back the amendment, snapshot supersession, and number allocations when replacement fails", async () => {
    const { tab, orderIds, receipt } = await createBilledAndSettledTab();
    await reopenDay();
    // Another sitting already owns bill number 2, so the replacement insert
    // fails on the unique (businessId, kind, number) index.
    const conflicting = await CustomerDocument.create({
      businessId,
      salesInstanceId: new Types.ObjectId(),
      kind: "bill",
      number: 2,
      status: "active",
      issuedAt: new Date(),
      workDay: "2026-01-01",
      timezone: "UTC",
      body: {},
    });

    const failed = await inject(
      "PATCH",
      `/api/v1/orders/${orderIds[0]}/invitation`,
      { reasonCode: "vipMarketing" },
    );
    expect(failed.statusCode).toBe(500);
    expect(isProblemDetails(failed)).toBe(true);

    const order = await Order.findById(orderIds[0]).lean();
    expect(order?.billingStatus).toBe("Paid");
    expect(
      await AuditEntry.countDocuments({ "target.id": orderIds[0] }),
    ).toBe(0);
    const instance = await SalesInstance.findById(tab._id)
      .select("billNumber receiptNumber edited")
      .lean();
    expect(instance).toMatchObject({
      billNumber: 1,
      receiptNumber: 1,
    });
    expect(instance?.edited).not.toBe(true);
    const report = await DailySalesReport.findOne({
      businessId,
      dailyReferenceNumber: 1,
    }).lean();
    expect(report?.edited).not.toBe(true);

    const documents = await CustomerDocument.find({
      salesInstanceId: tab._id,
    })
      .sort({ kind: 1, number: 1 })
      .lean();
    expect(
      documents.map((doc) => `${doc.kind}:${doc.number}:${doc.status}`),
    ).toEqual(["bill:1:active", "receipt:1:active"]);
    const sequences = await DocumentSequence.find({ businessId })
      .sort({ kind: 1 })
      .lean();
    expect(sequences.map((row) => `${row.kind}:${row.lastNumber}`)).toEqual([
      "bill:1",
      "receipt:1",
    ]);

    const receiptRead = await inject(
      "GET",
      `/api/v1/salesInstances/${tab._id}/receipt`,
    );
    expect(receiptRead.statusCode, receiptRead.body).toBe(200);
    expect(receiptRead.json().receiptNumber).toBe(1);
    expect(receiptRead.json().reviewQr.token).toBe(receipt.reviewQr.token);

    // Once the collision is gone the retry allocates number 2, proving the
    // rolled-back attempt consumed no number.
    await CustomerDocument.deleteOne({ _id: conflicting._id });
    const retried = await inject(
      "PATCH",
      `/api/v1/orders/${orderIds[0]}/invitation`,
      { reasonCode: "vipMarketing" },
    );
    expect(retried.statusCode, retried.body).toBe(200);
    const retriedBill = await inject(
      "GET",
      `/api/v1/salesInstances/${tab._id}/bill`,
    );
    expect(retriedBill.statusCode, retriedBill.body).toBe(200);
    expect(retriedBill.json()).toMatchObject({
      billNumber: 2,
      supersedesNumber: 1,
    });
  });
});
