/**
 * Receiver-pull order transfer — the destination tab's responsible employee
 * pulls selected drafts, whole sent batches, or a source tab's full contents
 * into their own tab in one atomic act, with no source approval. The source
 * responsible employee is notified in-app after the move (suppressed between
 * the actor's own tabs). Failures are RFC 9457 problem details.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { Types } from "mongoose";

import { generateTestToken, getTestApp } from "../setup.ts";
import {
  expectForbiddenDeclineReplay,
  markAttemptInFlight,
  testRequestHeaders,
} from "../helpers/idempotency.ts";
import { isProblemDetails } from "../helpers/problemDetails.ts";
import {
  createTestBatch,
  createTestBusiness,
  createTestOwnerCompany,
  createTestSchedule,
  fakeScheduleEntry,
} from "../helpers/fixtures.ts";
import Batch from "../../src/models/batch.ts";
import Employee from "../../src/models/employee.ts";
import Notification from "../../src/models/notification.ts";
import Order from "../../src/models/order.ts";
import Payment from "../../src/models/payment.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import Schedule from "../../src/models/schedule.ts";
import SalesPoint from "../../src/models/salesPoint.ts";
import User from "../../src/models/user.ts";
import BusinessGood from "../../src/models/businessGood.ts";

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

describe("Receiver-pull order transfer", () => {
  let businessId: Types.ObjectId;
  let tableOneId: Types.ObjectId;
  let tableTwoId: Types.ObjectId;
  let businessGoodId: Types.ObjectId;
  let scheduleEntries: ReturnType<typeof fakeScheduleEntry>[] = [];

  async function makeMember(
    roles: string[] = ["Manager"],
    onDuty = true,
  ): Promise<TestActor> {
    const actor = await makeUser();
    const employee = await Employee.create({
      businessId,
      userId: actor.userId,
      allEmployeeRoles: roles,
      taxNumber: `EMP-${new Types.ObjectId()}`,
      joinDate: new Date("2024-01-15"),
      vacationDaysPerYear: 20,
      active: true,
      onDuty,
    });
    // Employee- and supervisor-layer members may only enter inside a planned
    // shift window; managers always may. Schedule a shift starting now so
    // non-manager actors are on duty too. One schedule doc per day carries
    // every member's entry (the entry-window lookup reads a single doc).
    scheduleEntries = [
      ...scheduleEntries,
      fakeScheduleEntry({
        employeeId: employee._id,
        role: roles[0],
        start: new Date(),
      }),
    ];
    await Schedule.deleteMany({ businessId });
    await createTestSchedule({
      businessId,
      entries: scheduleEntries,
    });
    return actor;
  }

  async function createStaffTab(
    responsible: TestActor,
    overrides: {
      businessId?: Types.ObjectId;
      salesPointId?: Types.ObjectId;
      salesInstanceStatus?: string;
      openedAsRole?: string;
    } = {},
  ): Promise<{ salesInstanceId: Types.ObjectId; batchId: Types.ObjectId }> {
    const tabBusinessId = overrides.businessId ?? businessId;
    const instance = await SalesInstance.create({
      businessId: tabBusinessId,
      salesPointId: overrides.salesPointId ?? tableOneId,
      dailyReferenceNumber: 1,
      guests: 2,
      salesInstanceStatus: overrides.salesInstanceStatus ?? "Occupied",
      openedByUserId: responsible.userId,
      openedAsRole: overrides.openedAsRole ?? "employee",
      responsibleByUserId: responsible.userId,
    });
    const batch = await createTestBatch({
      businessId: tabBusinessId,
      salesInstanceId: instance._id,
      identificationCode: `PULL-${new Types.ObjectId().toString()}`,
      sentByUserId: responsible.userId,
    });
    return { salesInstanceId: instance._id, batchId: batch._id };
  }

  async function createOrderFor(params: {
    salesInstanceId: Types.ObjectId;
    businessId?: Types.ObjectId;
    batchId?: Types.ObjectId;
    orderNetPrice?: number;
    billingStatus?: string;
    orderStatus?: string;
  }) {
    return Order.create({
      businessId: params.businessId ?? businessId,
      salesInstanceId: params.salesInstanceId,
      businessGoodId,
      batchId: params.batchId,
      dailyReferenceNumber: 1,
      billingStatus: params.billingStatus ?? "Open",
      orderStatus: params.orderStatus ?? "Sent",
      orderGrossPrice: params.orderNetPrice ?? 20,
      orderNetPrice: params.orderNetPrice ?? 20,
      orderCostPrice: 5,
      createdAsRole: "employee",
    });
  }

  async function storedOrderTab(orderId: Types.ObjectId) {
    const stored = await Order.findById(orderId)
      .select("salesInstanceId")
      .lean<{ salesInstanceId: Types.ObjectId }>();
    return stored ? String(stored.salesInstanceId) : null;
  }

  async function storedBatchTab(batchId: Types.ObjectId) {
    const stored = await Batch.findById(batchId)
      .select("salesInstanceId identificationCode slices")
      .lean<{
        salesInstanceId: Types.ObjectId;
        identificationCode: string;
        slices?: { fulfilmentStatus: string }[];
      }>();
    return stored;
  }

  function pullOrders(
    actor: TestActor,
    destinationSalesInstanceId: Types.ObjectId,
    payload: Record<string, unknown>,
    idempotencyKey?: string,
  ) {
    return getTestApp().then((app) =>
      app.inject({
        method: "POST",
        url: `/api/v1/salesInstances/${destinationSalesInstanceId}/transferOrders`,
        headers: testRequestHeaders("POST", actor.auth, idempotencyKey),
        payload,
      }),
    );
  }

  beforeEach(async () => {
    scheduleEntries = [];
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

    const tableOne = await SalesPoint.create({
      businessId,
      salesPointName: "Table 1",
      salesPointType: "table",
      selfOrdering: false,
      qrCode: "b".repeat(64),
    });
    tableOneId = tableOne._id;
    const tableTwo = await SalesPoint.create({
      businessId,
      salesPointName: "Table 2",
      salesPointType: "table",
      selfOrdering: false,
      qrCode: "c".repeat(64),
    });
    tableTwoId = tableTwo._id;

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
  });

  it("pulls selected drafts into the destination tab and notifies the source responsible employee", async () => {
    const sourceResponsible = await makeMember(["Manager"]);
    const destinationResponsible = await makeMember(["Waiter"]);
    const source = await createStaffTab(sourceResponsible);
    const destination = await createStaffTab(destinationResponsible, {
      salesPointId: tableTwoId,
    });
    const pulledDraft = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      orderNetPrice: 10,
      orderStatus: "Draft",
    });
    const stayingDraft = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      orderNetPrice: 5,
      orderStatus: "Draft",
    });

    const response = await pullOrders(
      destinationResponsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: source.salesInstanceId.toString(),
        mode: "drafts",
        orderIds: [pulledDraft._id.toString()],
      },
    );

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      destinationSalesInstanceId: destination.salesInstanceId.toString(),
      sourceSalesInstanceId: source.salesInstanceId.toString(),
      movedOrderCount: 1,
      movedBatchCount: 0,
    });
    // The pulled draft leaves nothing behind; the unselected draft stays.
    expect(await storedOrderTab(pulledDraft._id)).toBe(
      String(destination.salesInstanceId),
    );
    expect(await storedOrderTab(stayingDraft._id)).toBe(
      String(source.salesInstanceId),
    );

    const notification = await Notification.findOne({
      "content.key": "notifications.templates.ordersTakenFromTab",
    }).lean<{
      customersRecipientsIds: Types.ObjectId[];
      content: { params: Record<string, unknown> };
    }>();
    expect(notification).toBeTruthy();
    expect(
      (notification?.customersRecipientsIds ?? []).map(String),
    ).toContain(String(sourceResponsible.userId));
    expect(
      (notification?.customersRecipientsIds ?? []).map(String),
    ).not.toContain(String(destinationResponsible.userId));
  });

  it("pulls a whole sent batch by a manager receiver, void lines included, and never splits it", async () => {
    const sourceResponsible = await makeMember(["Manager"]);
    const destinationResponsible = await makeMember(["Manager"]);
    const source = await createStaffTab(sourceResponsible);
    const destination = await createStaffTab(destinationResponsible, {
      salesPointId: tableTwoId,
    });
    const openLine = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      batchId: source.batchId,
      orderNetPrice: 20,
    });
    const voidLine = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      batchId: source.batchId,
      orderNetPrice: 20,
      billingStatus: "Void",
    });
    // A second batch on the source stays entirely behind, void line included.
    const stayingBatch = await createTestBatch({
      businessId,
      salesInstanceId: source.salesInstanceId,
      identificationCode: `PULL-${new Types.ObjectId().toString()}`,
      sentByUserId: sourceResponsible.userId,
    });
    const stayingVoidLine = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      batchId: stayingBatch._id,
      orderNetPrice: 15,
      billingStatus: "Invitation",
    });

    const response = await pullOrders(
      destinationResponsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: source.salesInstanceId.toString(),
        mode: "batches",
        batchIds: [source.batchId.toString()],
      },
    );

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      movedOrderCount: 2,
      movedBatchCount: 1,
      sourceBalance: { totalNetOwed: 0, outstandingBalance: 0 },
      destinationBalance: { totalNetOwed: 20, outstandingBalance: 20 },
    });
    expect(await storedOrderTab(openLine._id)).toBe(
      String(destination.salesInstanceId),
    );
    expect(await storedOrderTab(voidLine._id)).toBe(
      String(destination.salesInstanceId),
    );
    expect(await storedOrderTab(stayingVoidLine._id)).toBe(
      String(source.salesInstanceId),
    );

    const movedBatch = await storedBatchTab(source.batchId);
    expect(String(movedBatch?.salesInstanceId)).toBe(
      String(destination.salesInstanceId),
    );
    expect(movedBatch?.identificationCode).toMatch(/^PULL-/);
    expect(movedBatch?.slices?.map((slice) => slice.fulfilmentStatus)).toEqual(
      ["Sent"],
    );
    const unmovedBatch = await storedBatchTab(stayingBatch._id);
    expect(String(unmovedBatch?.salesInstanceId)).toBe(
      String(source.salesInstanceId),
    );
  });

  it("refuses a sent-batch pull by a receiver who is not a manager-and-above", async () => {
    const sourceResponsible = await makeMember(["Manager"]);
    const destinationResponsible = await makeMember(["Waiter"]);
    const source = await createStaffTab(sourceResponsible);
    const destination = await createStaffTab(destinationResponsible, {
      salesPointId: tableTwoId,
    });
    const line = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      batchId: source.batchId,
      orderNetPrice: 20,
    });

    const response = await pullOrders(
      destinationResponsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: source.salesInstanceId.toString(),
        mode: "batches",
        batchIds: [source.batchId.toString()],
      },
    );

    expect(response.statusCode).toBe(403);
    expect(isProblemDetails(response)).toBe(true);
    expect(await storedOrderTab(line._id)).toBe(
      String(source.salesInstanceId),
    );
  });

  it("refuses pulling a selected batch that holds no live orders", async () => {
    const sourceResponsible = await makeMember(["Manager"]);
    const destinationResponsible = await makeMember(["Manager"]);
    const source = await createStaffTab(sourceResponsible);
    const destination = await createStaffTab(destinationResponsible, {
      salesPointId: tableTwoId,
    });

    const response = await pullOrders(
      destinationResponsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: source.salesInstanceId.toString(),
        mode: "batches",
        batchIds: [source.batchId.toString()],
      },
    );

    expect(response.statusCode).toBe(400);
    expect(isProblemDetails(response)).toBe(true);
    const batch = await storedBatchTab(source.batchId);
    expect(String(batch?.salesInstanceId)).toBe(
      String(source.salesInstanceId),
    );
  });

  it("refuses a sent-batch pull by a supervisor-layer receiver", async () => {
    const sourceResponsible = await makeMember(["Manager"]);
    const destinationResponsible = await makeMember(["Supervisor"]);
    const source = await createStaffTab(sourceResponsible);
    const destination = await createStaffTab(destinationResponsible, {
      salesPointId: tableTwoId,
    });
    const line = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      batchId: source.batchId,
      orderNetPrice: 20,
    });

    const response = await pullOrders(
      destinationResponsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: source.salesInstanceId.toString(),
        mode: "batches",
        batchIds: [source.batchId.toString()],
      },
    );

    expect(response.statusCode).toBe(403);
    expect(isProblemDetails(response)).toBe(true);
    expect(await storedOrderTab(line._id)).toBe(
      String(source.salesInstanceId),
    );
  });

  it("pulls drafts from a source tab that is in Bill status", async () => {
    const sourceResponsible = await makeMember(["Manager"]);
    const destinationResponsible = await makeMember(["Manager"]);
    const source = await createStaffTab(sourceResponsible, {
      salesInstanceStatus: "Bill",
    });
    const destination = await createStaffTab(destinationResponsible, {
      salesPointId: tableTwoId,
      salesInstanceStatus: "Bill",
    });
    const draft = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      orderStatus: "Draft",
      orderNetPrice: 20,
    });

    const response = await pullOrders(
      destinationResponsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: source.salesInstanceId.toString(),
        mode: "drafts",
        orderIds: [draft._id.toString()],
      },
    );

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ movedOrderCount: 1 });
    expect(await storedOrderTab(draft._id)).toBe(
      String(destination.salesInstanceId),
    );
  });

  it("refuses a sent-batch pull once the source tab has recorded payments, but still allows draft pulls", async () => {
    const sourceResponsible = await makeMember(["Manager"]);
    const destinationResponsible = await makeMember(["Manager"]);
    const source = await createStaffTab(sourceResponsible);
    const destination = await createStaffTab(destinationResponsible, {
      salesPointId: tableTwoId,
    });
    const sentLine = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      batchId: source.batchId,
      orderNetPrice: 20,
    });
    const draft = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      orderNetPrice: 10,
      orderStatus: "Draft",
    });
    await Payment.create({
      businessId,
      salesInstanceId: source.salesInstanceId,
      paymentMethodType: "Cash",
      methodBranch: "Cash",
      amount: 5,
      takenByUserId: sourceResponsible.userId,
      takenByCapacity: "employee",
      takenAt: new Date(),
      status: "settled",
    });

    const sentResponse = await pullOrders(
      destinationResponsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: source.salesInstanceId.toString(),
        mode: "batches",
        batchIds: [source.batchId.toString()],
      },
    );
    expect(sentResponse.statusCode).toBe(409);
    expect(isProblemDetails(sentResponse)).toBe(true);
    expect(await storedOrderTab(sentLine._id)).toBe(
      String(source.salesInstanceId),
    );

    const draftResponse = await pullOrders(
      destinationResponsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: source.salesInstanceId.toString(),
        mode: "drafts",
        orderIds: [draft._id.toString()],
      },
    );
    expect(draftResponse.statusCode).toBe(200);
    expect(await storedOrderTab(draft._id)).toBe(
      String(destination.salesInstanceId),
    );
  });

  it("refuses to move a batch holding a Paid line", async () => {
    const sourceResponsible = await makeMember(["Manager"]);
    const destinationResponsible = await makeMember(["Manager"]);
    const source = await createStaffTab(sourceResponsible);
    const destination = await createStaffTab(destinationResponsible, {
      salesPointId: tableTwoId,
    });
    const paidLine = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      batchId: source.batchId,
      orderNetPrice: 20,
      billingStatus: "Paid",
    });
    const openLine = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      batchId: source.batchId,
      orderNetPrice: 10,
    });

    const response = await pullOrders(
      destinationResponsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: source.salesInstanceId.toString(),
        mode: "batches",
        batchIds: [source.batchId.toString()],
      },
    );

    expect(response.statusCode).toBe(409);
    expect(isProblemDetails(response)).toBe(true);
    expect(await storedOrderTab(paidLine._id)).toBe(
      String(source.salesInstanceId),
    );
    expect(await storedOrderTab(openLine._id)).toBe(
      String(source.salesInstanceId),
    );
  });

  it("pulls the full contents: every draft and not-yet-paid batch, leaving a Paid-holding batch behind", async () => {
    const sourceResponsible = await makeMember(["Manager"]);
    const destinationResponsible = await makeMember(["Manager"]);
    const source = await createStaffTab(sourceResponsible);
    const destination = await createStaffTab(destinationResponsible, {
      salesPointId: tableTwoId,
    });
    const draft = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      orderNetPrice: 10,
      orderStatus: "Draft",
    });
    const openLine = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      batchId: source.batchId,
      orderNetPrice: 20,
    });
    const paidBatch = await createTestBatch({
      businessId,
      salesInstanceId: source.salesInstanceId,
      identificationCode: `PULL-${new Types.ObjectId().toString()}`,
      sentByUserId: sourceResponsible.userId,
    });
    const paidLine = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      batchId: paidBatch._id,
      orderNetPrice: 30,
      billingStatus: "Paid",
    });
    const paidBatchOpenLine = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      batchId: paidBatch._id,
      orderNetPrice: 5,
    });

    const response = await pullOrders(
      destinationResponsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: source.salesInstanceId.toString(),
        mode: "fullContents",
      },
    );

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      movedOrderCount: 2,
      movedBatchCount: 1,
      skippedPaidDraftCount: 0,
      // The partial move is reported, never silent.
      skippedPaidBatchCount: 1,
      destinationBalance: { totalNetOwed: 20, outstandingBalance: 20 },
      sourceBalance: { totalNetOwed: 35, outstandingBalance: 5 },
    });
    expect(await storedOrderTab(draft._id)).toBe(
      String(destination.salesInstanceId),
    );
    expect(await storedOrderTab(openLine._id)).toBe(
      String(destination.salesInstanceId),
    );
    // The batch holding the Paid line never splits and never moves.
    expect(await storedOrderTab(paidLine._id)).toBe(
      String(source.salesInstanceId),
    );
    expect(await storedOrderTab(paidBatchOpenLine._id)).toBe(
      String(source.salesInstanceId),
    );
    // The source tab stays open under its responsible employee.
    const sourceTab = await SalesInstance.findById(source.salesInstanceId)
      .select("salesInstanceStatus responsibleByUserId")
      .lean<{ salesInstanceStatus: string; responsibleByUserId: Types.ObjectId }>();
    expect(sourceTab?.salesInstanceStatus).toBe("Occupied");
    expect(String(sourceTab?.responsibleByUserId)).toBe(
      String(sourceResponsible.userId),
    );
  });

  it("never moves a Paid draft in a full-contents pull", async () => {
    const sourceResponsible = await makeMember(["Manager"]);
    const destinationResponsible = await makeMember(["Manager"]);
    const source = await createStaffTab(sourceResponsible);
    const destination = await createStaffTab(destinationResponsible, {
      salesPointId: tableTwoId,
    });
    const draft = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      orderNetPrice: 10,
      orderStatus: "Draft",
    });
    // Unreachable through the API, but Paid lines never move in any mode.
    const paidDraft = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      orderNetPrice: 10,
      orderStatus: "Draft",
      billingStatus: "Paid",
    });

    const response = await pullOrders(
      destinationResponsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: source.salesInstanceId.toString(),
        mode: "fullContents",
      },
    );

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      movedOrderCount: 1,
      skippedPaidDraftCount: 1,
      skippedPaidBatchCount: 0,
    });
    expect(await storedOrderTab(draft._id)).toBe(
      String(destination.salesInstanceId),
    );
    expect(await storedOrderTab(paidDraft._id)).toBe(
      String(source.salesInstanceId),
    );
  });

  it("refuses a full-contents pull once the source tab has recorded payments", async () => {
    const sourceResponsible = await makeMember(["Manager"]);
    const destinationResponsible = await makeMember(["Manager"]);
    const source = await createStaffTab(sourceResponsible);
    const destination = await createStaffTab(destinationResponsible, {
      salesPointId: tableTwoId,
    });
    const line = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      batchId: source.batchId,
      orderNetPrice: 20,
    });
    await Payment.create({
      businessId,
      salesInstanceId: source.salesInstanceId,
      paymentMethodType: "Cash",
      methodBranch: "Cash",
      amount: 5,
      takenByUserId: sourceResponsible.userId,
      takenByCapacity: "employee",
      takenAt: new Date(),
      status: "settled",
    });

    const response = await pullOrders(
      destinationResponsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: source.salesInstanceId.toString(),
        mode: "fullContents",
      },
    );

    expect(response.statusCode).toBe(409);
    expect(isProblemDetails(response)).toBe(true);
    expect(await storedOrderTab(line._id)).toBe(
      String(source.salesInstanceId),
    );
  });

  it("refuses a full-contents pull by a receiver who is not a manager-and-above", async () => {
    const sourceResponsible = await makeMember(["Manager"]);
    const destinationResponsible = await makeMember(["Waiter"]);
    const source = await createStaffTab(sourceResponsible);
    const destination = await createStaffTab(destinationResponsible, {
      salesPointId: tableTwoId,
    });
    const line = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      batchId: source.batchId,
      orderNetPrice: 20,
    });

    const response = await pullOrders(
      destinationResponsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: source.salesInstanceId.toString(),
        mode: "fullContents",
      },
    );

    expect(response.statusCode).toBe(403);
    expect(isProblemDetails(response)).toBe(true);
    expect(await storedOrderTab(line._id)).toBe(
      String(source.salesInstanceId),
    );
  });

  it("moves orders between the actor's own tabs with no notification", async () => {
    const responsible = await makeMember(["Manager"]);
    const source = await createStaffTab(responsible);
    const destination = await createStaffTab(responsible, {
      salesPointId: tableTwoId,
    });
    const line = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      batchId: source.batchId,
      orderNetPrice: 20,
    });

    const response = await pullOrders(responsible, destination.salesInstanceId, {
      sourceSalesInstanceId: source.salesInstanceId.toString(),
      mode: "batches",
      batchIds: [source.batchId.toString()],
    });

    expect(response.statusCode).toBe(200);
    expect(await storedOrderTab(line._id)).toBe(
      String(destination.salesInstanceId),
    );
    expect(
      await Notification.countDocuments({
        "content.key": "notifications.templates.ordersTakenFromTab",
      }),
    ).toBe(0);
  });

  it("succeeds moving nothing when a full-contents pull finds an empty source, and still notifies once per pull", async () => {
    const sourceResponsible = await makeMember(["Manager"]);
    const destinationResponsible = await makeMember(["Manager"]);
    const source = await createStaffTab(sourceResponsible);
    const destination = await createStaffTab(destinationResponsible, {
      salesPointId: tableTwoId,
    });

    const response = await pullOrders(
      destinationResponsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: source.salesInstanceId.toString(),
        mode: "fullContents",
      },
    );

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      movedOrderCount: 0,
      movedBatchCount: 0,
      skippedPaidDraftCount: 0,
      skippedPaidBatchCount: 0,
    });
    const notification = await Notification.findOne({
      "content.key": "notifications.templates.ordersTakenFromTab",
    }).lean<{ customersRecipientsIds: Types.ObjectId[] }>();
    expect(notification).toBeTruthy();
    expect(
      (notification?.customersRecipientsIds ?? []).map(String),
    ).toContain(String(sourceResponsible.userId));
  });

  it("refuses a pull by an on-duty employee who is not the destination tab's responsible employee", async () => {
    const sourceResponsible = await makeMember(["Manager"]);
    const destinationResponsible = await makeMember(["Manager"]);
    const outsider = await makeMember(["Manager"]);
    const source = await createStaffTab(sourceResponsible);
    const destination = await createStaffTab(destinationResponsible, {
      salesPointId: tableTwoId,
    });
    const draft = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      orderNetPrice: 10,
      orderStatus: "Draft",
    });

    const response = await pullOrders(outsider, destination.salesInstanceId, {
      sourceSalesInstanceId: source.salesInstanceId.toString(),
      mode: "drafts",
      orderIds: [draft._id.toString()],
    });

    expect(response.statusCode).toBe(403);
    expect(isProblemDetails(response)).toBe(true);
    expect(await storedOrderTab(draft._id)).toBe(
      String(source.salesInstanceId),
    );
  });

  it("replays a completed non-responsible pull refusal", async () => {
    const sourceResponsible = await makeMember(["Manager"]);
    const destinationResponsible = await makeMember(["Manager"]);
    const outsider = await makeMember(["Manager"]);
    const source = await createStaffTab(sourceResponsible);
    const destination = await createStaffTab(destinationResponsible, {
      salesPointId: tableTwoId,
    });
    const draft = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      orderNetPrice: 10,
      orderStatus: "Draft",
    });
    const key = "transfer-not-responsible-once";
    const payload = {
      sourceSalesInstanceId: source.salesInstanceId.toString(),
      mode: "drafts",
      orderIds: [draft._id.toString()],
    };
    const app = await getTestApp();

    await expectForbiddenDeclineReplay({
      inject: (options) => app.inject(options),
      request: {
        method: "POST",
        url: `/api/v1/salesInstances/${destination.salesInstanceId}/transferOrders`,
        authorization: outsider.auth,
        payload,
      },
      key,
      expectedDetail: /destination tab's responsible employee/i,
      beforeReplay: async () => {
        expect(await storedOrderTab(draft._id)).toBe(
          String(source.salesInstanceId),
        );
        await SalesInstance.findByIdAndUpdate(destination.salesInstanceId, {
          $set: { responsibleByUserId: outsider.userId },
        });
      },
    });
    expect(await storedOrderTab(draft._id)).toBe(
      String(source.salesInstanceId),
    );

    const newAttempt = await pullOrders(
      outsider,
      destination.salesInstanceId,
      payload,
      "transfer-not-responsible-new",
    );
    expect(newAttempt.statusCode, newAttempt.body).toBe(200);
    expect(await storedOrderTab(draft._id)).toBe(
      String(destination.salesInstanceId),
    );
  });

  it("refuses an off-duty destination responsible employee", async () => {
    const sourceResponsible = await makeMember(["Manager"]);
    const destinationResponsible = await makeMember(["Manager"], false);
    const source = await createStaffTab(sourceResponsible);
    const destination = await createStaffTab(destinationResponsible, {
      salesPointId: tableTwoId,
    });
    const draft = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      orderNetPrice: 10,
      orderStatus: "Draft",
    });

    const response = await pullOrders(
      destinationResponsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: source.salesInstanceId.toString(),
        mode: "drafts",
        orderIds: [draft._id.toString()],
      },
    );

    expect(response.statusCode).toBe(403);
    expect(isProblemDetails(response)).toBe(true);
    expect(await storedOrderTab(draft._id)).toBe(
      String(source.salesInstanceId),
    );
  });

  it("refuses closed, customer-opened, and cross-business tabs", async () => {
    const sourceResponsible = await makeMember(["Manager"]);
    const destinationResponsible = await makeMember(["Manager"]);
    const destination = await createStaffTab(destinationResponsible, {
      salesPointId: tableTwoId,
    });

    async function expectRefused(
      destinationTab: { salesInstanceId: Types.ObjectId },
      sourceTab: { salesInstanceId: Types.ObjectId },
      actor: TestActor,
    ) {
      const response = await pullOrders(actor, destinationTab.salesInstanceId, {
        sourceSalesInstanceId: sourceTab.salesInstanceId.toString(),
        mode: "fullContents",
      });
      expect(response.statusCode).toBe(409);
      expect(isProblemDetails(response)).toBe(true);
    }

    const closedDestination = await createStaffTab(destinationResponsible, {
      salesInstanceStatus: "Closed",
    });
    const source = await createStaffTab(sourceResponsible);
    await expectRefused(closedDestination, source, destinationResponsible);

    const closedSource = await createStaffTab(sourceResponsible, {
      salesInstanceStatus: "Closed",
    });
    await expectRefused(destination, closedSource, destinationResponsible);

    const customerSource = await createStaffTab(sourceResponsible, {
      salesInstanceStatus: "Occupied",
      openedAsRole: "customer",
    });
    await expectRefused(destination, customerSource, destinationResponsible);

    const customerDestination = await createStaffTab(destinationResponsible, {
      openedAsRole: "customer",
    });
    await expectRefused(customerDestination, source, destinationResponsible);

    const otherBusiness = await createTestBusiness({
      tradeName: "Other Restaurant",
      legalName: "Other Restaurant LLC",
      email: "other@restaurant.com",
      phoneNumber: "1234567890",
      taxNumber: `TAX-${new Types.ObjectId()}`,
      currencyTrade: "USD",
      address: validAddress,
    });
    const otherPoint = await SalesPoint.create({
      businessId: otherBusiness._id,
      salesPointName: "Table 9",
      salesPointType: "table",
      selfOrdering: false,
      qrCode: "d".repeat(64),
    });
    const crossBusinessSource = await createStaffTab(sourceResponsible, {
      businessId: otherBusiness._id,
      salesPointId: otherPoint._id,
    });
    await expectRefused(
      destination,
      crossBusinessSource,
      destinationResponsible,
    );
  });

  it("refuses pulling a tab into itself and refuses missing tabs", async () => {
    const responsible = await makeMember(["Manager"]);
    const source = await createStaffTab(responsible);
    const destination = await createStaffTab(responsible, {
      salesPointId: tableTwoId,
    });

    const sameTab = await pullOrders(responsible, source.salesInstanceId, {
      sourceSalesInstanceId: source.salesInstanceId.toString(),
      mode: "fullContents",
    });
    expect(sameTab.statusCode).toBe(400);
    expect(isProblemDetails(sameTab)).toBe(true);

    const missingDestination = await pullOrders(
      responsible,
      new Types.ObjectId(),
      {
        sourceSalesInstanceId: source.salesInstanceId.toString(),
        mode: "fullContents",
      },
    );
    expect(missingDestination.statusCode).toBe(404);
    expect(isProblemDetails(missingDestination)).toBe(true);

    const missingSource = await pullOrders(
      responsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: new Types.ObjectId().toString(),
        mode: "fullContents",
      },
    );
    expect(missingSource.statusCode).toBe(404);
    expect(isProblemDetails(missingSource)).toBe(true);
  });

  it("refuses selections that are not drafts or batches on the source tab, moving nothing", async () => {
    const sourceResponsible = await makeMember(["Manager"]);
    const destinationResponsible = await makeMember(["Manager"]);
    const source = await createStaffTab(sourceResponsible);
    const destination = await createStaffTab(destinationResponsible, {
      salesPointId: tableTwoId,
    });
    const sentLine = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      batchId: source.batchId,
      orderNetPrice: 20,
    });
    const foreignDraft = await createOrderFor({
      salesInstanceId: destination.salesInstanceId,
      orderNetPrice: 10,
      orderStatus: "Draft",
    });

    // A sent order id is not a draft selection.
    const sentAsDraft = await pullOrders(
      destinationResponsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: source.salesInstanceId.toString(),
        mode: "drafts",
        orderIds: [sentLine._id.toString()],
      },
    );
    expect(sentAsDraft.statusCode).toBe(400);
    expect(isProblemDetails(sentAsDraft)).toBe(true);

    // A draft on another tab is not on the source tab.
    const foreign = await pullOrders(
      destinationResponsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: source.salesInstanceId.toString(),
        mode: "drafts",
        orderIds: [foreignDraft._id.toString()],
      },
    );
    expect(foreign.statusCode).toBe(400);
    expect(isProblemDetails(foreign)).toBe(true);

    // A batch on another tab is not on the source tab.
    const wrongBatch = await pullOrders(
      destinationResponsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: source.salesInstanceId.toString(),
        mode: "batches",
        batchIds: [destination.batchId.toString()],
      },
    );
    expect(wrongBatch.statusCode).toBe(400);
    expect(isProblemDetails(wrongBatch)).toBe(true);

    expect(await storedOrderTab(sentLine._id)).toBe(
      String(source.salesInstanceId),
    );
    expect(await storedOrderTab(foreignDraft._id)).toBe(
      String(destination.salesInstanceId),
    );
  });

  it("rejects mode/selection mismatches and server-owned fields at the boundary", async () => {
    const responsible = await makeMember(["Manager"]);
    const source = await createStaffTab(responsible);
    const destination = await createStaffTab(responsible, {
      salesPointId: tableTwoId,
    });
    const sourceId = source.salesInstanceId.toString();

    const draftsWithoutIds = await pullOrders(
      responsible,
      destination.salesInstanceId,
      { sourceSalesInstanceId: sourceId, mode: "drafts" },
    );
    expect(draftsWithoutIds.statusCode).toBe(400);
    expect(isProblemDetails(draftsWithoutIds)).toBe(true);

    const batchesWithOrderIds = await pullOrders(
      responsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: sourceId,
        mode: "batches",
        orderIds: [new Types.ObjectId().toString()],
      },
    );
    expect(batchesWithOrderIds.statusCode).toBe(400);
    expect(isProblemDetails(batchesWithOrderIds)).toBe(true);

    const fullWithBatchIds = await pullOrders(
      responsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: sourceId,
        mode: "fullContents",
        batchIds: [source.batchId.toString()],
      },
    );
    expect(fullWithBatchIds.statusCode).toBe(400);
    expect(isProblemDetails(fullWithBatchIds)).toBe(true);

    const serverOwnedField = await pullOrders(
      responsible,
      destination.salesInstanceId,
      {
        sourceSalesInstanceId: sourceId,
        mode: "fullContents",
        billingStatus: "Paid",
      },
    );
    expect(serverOwnedField.statusCode).toBe(400);
    expect(isProblemDetails(serverOwnedField)).toBe(true);
  });

  it("requires an Idempotency-Key and replays a same-key order transfer once", async () => {
    const sourceResponsible = await makeMember(["Manager"]);
    const destinationResponsible = await makeMember(["Manager"]);
    const source = await createStaffTab(sourceResponsible);
    const destination = await createStaffTab(destinationResponsible, {
      salesPointId: tableTwoId,
    });
    const firstDraft = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      orderNetPrice: 10,
      orderStatus: "Draft",
    });
    const secondDraft = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      orderNetPrice: 5,
      orderStatus: "Draft",
    });
    const thirdDraft = await createOrderFor({
      salesInstanceId: source.salesInstanceId,
      orderNetPrice: 7,
      orderStatus: "Draft",
    });
    const url = `/api/v1/salesInstances/${destination.salesInstanceId}/transferOrders`;
    const key = "transfer-orders-retry";
    const headers = testRequestHeaders("POST", destinationResponsible.auth, key);
    const payload = {
      sourceSalesInstanceId: source.salesInstanceId.toString(),
      mode: "drafts",
      orderIds: [firstDraft._id.toString(), thirdDraft._id.toString()],
    };

    const missingKey = await getTestApp().then((app) =>
      app.inject({
        method: "POST",
        url,
        headers: { authorization: destinationResponsible.auth },
        payload,
      }),
    );
    expect(missingKey.statusCode).toBe(400);
    expect(isProblemDetails(missingKey)).toBe(true);
    expect(await storedOrderTab(firstDraft._id)).toBe(
      String(source.salesInstanceId),
    );
    expect(await storedOrderTab(thirdDraft._id)).toBe(
      String(source.salesInstanceId),
    );

    const first = await getTestApp().then((app) =>
      app.inject({
        method: "POST",
        url,
        headers,
        payload,
      }),
    );
    expect(first.statusCode, first.body).toBe(200);
    expect(first.headers["idempotency-key"]).toBe(key);
    expect(await storedOrderTab(firstDraft._id)).toBe(
      String(destination.salesInstanceId),
    );
    expect(await storedOrderTab(thirdDraft._id)).toBe(
      String(destination.salesInstanceId),
    );

    const retry = await getTestApp().then((app) =>
      app.inject({
        method: "POST",
        url,
        headers,
        payload: {
          ...payload,
          orderIds: [...payload.orderIds].reverse(),
        },
      }),
    );
    expect(retry.statusCode, retry.body).toBe(200);
    expect(retry.headers["idempotency-key"]).toBe(key);
    expect(retry.json()).toEqual(first.json());
    expect(await storedOrderTab(firstDraft._id)).toBe(
      String(destination.salesInstanceId),
    );
    expect(await storedOrderTab(thirdDraft._id)).toBe(
      String(destination.salesInstanceId),
    );
    expect(
      await Notification.countDocuments({
        "content.key": "notifications.templates.ordersTakenFromTab",
      }),
    ).toBe(1);

    const different = await getTestApp().then((app) =>
      app.inject({
        method: "POST",
        url,
        headers,
        payload: { ...payload, orderIds: [secondDraft._id.toString()] },
      }),
    );
    expect(different.statusCode).toBe(409);
    expect(isProblemDetails(different)).toBe(true);
    expect(await storedOrderTab(secondDraft._id)).toBe(
      String(source.salesInstanceId),
    );

    await markAttemptInFlight(key);
    const inFlight = await getTestApp().then((app) =>
      app.inject({
        method: "POST",
        url,
        headers,
        payload,
      }),
    );
    expect(inFlight.statusCode).toBe(409);
    expect(inFlight.json().type).toBe(
      "https://restaurant-pos.app/errors/idempotency-in-progress",
    );
    expect(
      await Notification.countDocuments({
        "content.key": "notifications.templates.ordersTakenFromTab",
      }),
    ).toBe(1);
  });

});
