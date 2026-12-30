/**
 * Bill lifecycle acts — request-bill, responsible-only close (covering
 * payment and zero-owed close). Any on-duty employee may request the bill;
 * only the tab's responsible employee may close the tab, and a bill that
 * owes nothing closes with no Payment recorded. Failures are RFC 9457
 * problem details.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { Types } from "mongoose";

import { generateTestToken, getTestApp } from "../setup.ts";
import { isProblemDetails } from "../helpers/problemDetails.ts";
import {
  expectForbiddenDeclineReplay,
  markAttemptInFlight,
  testRequestHeaders,
} from "../helpers/idempotency.ts";
import {
  createTestBatch,
  createTestBusiness,
  createTestOwnerCompany,
} from "../helpers/fixtures.ts";
import Employee from "../../src/models/employee.ts";
import Order from "../../src/models/order.ts";
import Payment from "../../src/models/payment.ts";
import Reservation from "../../src/models/reservation.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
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

describe("Bill lifecycle acts", () => {
  let businessId: Types.ObjectId;
  let tableId: Types.ObjectId;
  let businessGoodId: Types.ObjectId;
  let responsible: TestActor;
  let ownerActor: TestActor;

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

  async function createStaffTab(
    overrides: {
      salesInstanceStatus?: string;
      openedAsRole?: string;
      responsibleByUserId?: Types.ObjectId;
      reservationId?: Types.ObjectId;
    } = {},
  ): Promise<{ salesInstanceId: Types.ObjectId; batchId: Types.ObjectId }> {
    const instance = await SalesInstance.create({
      businessId,
      salesPointId: tableId,
      dailyReferenceNumber: 1,
      guests: 2,
      salesInstanceStatus: overrides.salesInstanceStatus ?? "Occupied",
      openedByUserId: overrides.responsibleByUserId ?? responsible.userId,
      openedAsRole: overrides.openedAsRole ?? "employee",
      responsibleByUserId:
        overrides.responsibleByUserId ?? responsible.userId,
      reservationId: overrides.reservationId,
    });
    const batch = await createTestBatch({
      businessId,
      salesInstanceId: instance._id,
      identificationCode: `BILL-${new Types.ObjectId().toString()}`,
      sentByUserId: responsible.userId,
    });
    return { salesInstanceId: instance._id, batchId: batch._id };
  }

  async function createOrderFor(params: {
    salesInstanceId?: Types.ObjectId;
    batchId?: Types.ObjectId;
    orderNetPrice?: number;
    billingStatus?: string;
    orderStatus?: string;
    orderTaxAmount?: number;
  } = {}) {
    return Order.create({
      businessId,
      salesInstanceId: params.salesInstanceId,
      businessGoodId,
      batchId: params.batchId,
      dailyReferenceNumber: 1,
      billingStatus: params.billingStatus ?? "Open",
      orderStatus: params.orderStatus ?? "Sent",
      orderGrossPrice: params.orderNetPrice ?? 20,
      orderNetPrice: params.orderNetPrice ?? 20,
      orderCostPrice: 5,
      orderTaxAmount: params.orderTaxAmount ?? 0,
      createdByUserId: responsible.userId,
      createdAsRole: "employee",
    });
  }

  async function storedStatus(salesInstanceId: Types.ObjectId) {
    const stored = await SalesInstance.findById(salesInstanceId)
      .select("salesInstanceStatus")
      .lean<{ salesInstanceStatus: string }>();
    return stored?.salesInstanceStatus;
  }

  function requestBill(
    actor: TestActor,
    salesInstanceId: Types.ObjectId,
    payload?: Record<string, unknown>,
    idempotencyKey?: string,
  ) {
    return getTestApp().then((app) =>
      app.inject({
        method: "POST",
        url: `/api/v1/salesInstances/${salesInstanceId}/requestBill`,
        headers: testRequestHeaders("POST", actor.auth, idempotencyKey),
        payload,
      }),
    );
  }

  /** The business owner signed in, linked to an on-duty membership. */
  async function makeOnDutyOwner(): Promise<TestActor> {
    await Employee.create({
      businessId,
      userId: ownerActor.userId,
      allEmployeeRoles: ["Manager"],
      taxNumber: `EMP-${new Types.ObjectId()}`,
      joinDate: new Date("2024-01-15"),
      vacationDaysPerYear: 20,
      active: true,
      onDuty: true,
    });
    return ownerActor;
  }

  function recordPayment(
    actor: TestActor,
    salesInstanceId: Types.ObjectId,
    amount: number,
  ) {
    return getTestApp().then((app) =>
      app.inject({
        method: "POST",
        url: "/api/v1/payments",
        headers: testRequestHeaders("POST", actor.auth),
        payload: {
          salesInstanceId: salesInstanceId.toString(),
          paymentMethodType: "Cash",
          methodBranch: "Cash",
          amount,
        },
      }),
    );
  }

  beforeEach(async () => {
    const owner = await createTestOwnerCompany();
    ownerActor = {
      userId: owner.user._id,
      auth: await generateTestToken({
        id: owner.user._id.toString(),
        email: owner.user.personalDetails.email,
        type: "user",
        role: "Customer",
      }),
    };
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

    responsible = await makeMember(["Manager"]);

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

  it("moves an occupied employee tab to Bill for any on-duty employee", async () => {
    const other = await makeMember(["Manager"]);
    const tab = await createStaffTab();
    await createOrderFor({
      salesInstanceId: tab.salesInstanceId,
      batchId: tab.batchId,
      orderNetPrice: 20,
    });

    const response = await requestBill(other, tab.salesInstanceId);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      salesInstanceId: tab.salesInstanceId.toString(),
      salesInstanceStatus: "Bill",
    });
    expect(await storedStatus(tab.salesInstanceId)).toBe("Bill");
  });

  it("is a successful no-op when the bill is requested again", async () => {
    const tab = await createStaffTab({ salesInstanceStatus: "Bill" });

    const response = await requestBill(responsible, tab.salesInstanceId);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      salesInstanceStatus: "Bill",
    });
    expect(await storedStatus(tab.salesInstanceId)).toBe("Bill");
  });

  it("refuses a closed tab", async () => {
    const tab = await createStaffTab({ salesInstanceStatus: "Closed" });

    const response = await requestBill(responsible, tab.salesInstanceId);

    expect(response.statusCode).toBe(409);
    expect(isProblemDetails(response)).toBe(true);
    expect(await storedStatus(tab.salesInstanceId)).toBe("Closed");
  });

  it("refuses a reserved tab, which never holds a bill", async () => {
    const tab = await createStaffTab({ salesInstanceStatus: "Reserved" });

    const response = await requestBill(responsible, tab.salesInstanceId);

    expect(response.statusCode).toBe(409);
    expect(isProblemDetails(response)).toBe(true);
    expect(await storedStatus(tab.salesInstanceId)).toBe("Reserved");
  });

  it("refuses an off-duty employee and a customer-opened tab", async () => {
    const offDuty = await makeMember(["Manager"], false);
    const tab = await createStaffTab();

    const offDutyResponse = await requestBill(offDuty, tab.salesInstanceId);
    expect(offDutyResponse.statusCode).toBe(403);
    expect(isProblemDetails(offDutyResponse)).toBe(true);
    expect(await storedStatus(tab.salesInstanceId)).toBe("Occupied");

    const customerTab = await createStaffTab({ openedAsRole: "customer" });
    const customerResponse = await requestBill(
      responsible,
      customerTab.salesInstanceId,
    );
    expect(customerResponse.statusCode).toBe(409);
    expect(isProblemDetails(customerResponse)).toBe(true);
    expect(await storedStatus(customerTab.salesInstanceId)).toBe("Occupied");
  });

  it("rejects a client-supplied instance status at the boundary", async () => {
    const tab = await createStaffTab();

    const response = await requestBill(responsible, tab.salesInstanceId, {
      salesInstanceStatus: "Bill",
    });

    expect(response.statusCode).toBe(400);
    expect(isProblemDetails(response)).toBe(true);
    expect(await storedStatus(tab.salesInstanceId)).toBe("Occupied");
  });

  it("refuses a missing tab", async () => {
    const response = await requestBill(
      responsible,
      new Types.ObjectId(),
    );

    expect(response.statusCode).toBe(404);
    expect(isProblemDetails(response)).toBe(true);
  });

  it("replays a committed bill request after the first reply is lost", async () => {
    const tab = await createStaffTab();
    await createOrderFor({
      salesInstanceId: tab.salesInstanceId,
      batchId: tab.batchId,
      orderNetPrice: 20,
    });
    const app = await getTestApp();
    const key = "request-bill-lost-reply";
    const headers = testRequestHeaders("POST", responsible.auth, key);
    const url = `/api/v1/salesInstances/${tab.salesInstanceId}/requestBill`;

    const lost = await app.inject({
      method: "POST",
      url,
      headers: { ...headers, "x-test-fail-response": "1" },
    });
    expect(lost.statusCode).toBe(500);
    expect(await storedStatus(tab.salesInstanceId)).toBe("Bill");

    const retry = await app.inject({
      method: "POST",
      url,
      headers,
    });
    expect(retry.statusCode, retry.body).toBe(200);
    expect(retry.headers["idempotency-key"]).toBe(key);
    expect(retry.json().bill).toBeTruthy();
    expect(await storedStatus(tab.salesInstanceId)).toBe("Bill");
  });

  it("requires an Idempotency-Key to request a bill and replays the first bill on retry", async () => {
    const tab = await createStaffTab();
    await createOrderFor({
      salesInstanceId: tab.salesInstanceId,
      batchId: tab.batchId,
      orderNetPrice: 20,
    });
    const url = `/api/v1/salesInstances/${tab.salesInstanceId}/requestBill`;

    const missingKey = await getTestApp().then((app) =>
      app.inject({
        method: "POST",
        url,
        headers: { authorization: responsible.auth },
      }),
    );
    expect(missingKey.statusCode).toBe(400);
    expect(isProblemDetails(missingKey)).toBe(true);
    expect(await storedStatus(tab.salesInstanceId)).toBe("Occupied");

    const key = "request-bill-retry";
    const first = await requestBill(
      responsible,
      tab.salesInstanceId,
      undefined,
      key,
    );
    expect(first.statusCode, first.body).toBe(200);
    expect(first.headers["idempotency-key"]).toBe(key);
    expect(first.json().bill.copyKind).toBe("original");

    const retry = await requestBill(
      responsible,
      tab.salesInstanceId,
      undefined,
      key,
    );
    expect(retry.statusCode, retry.body).toBe(200);
    expect(retry.headers["idempotency-key"]).toBe(key);
    expect(retry.json()).toEqual(first.json());

    await markAttemptInFlight(key);
    const inFlight = await requestBill(
      responsible,
      tab.salesInstanceId,
      undefined,
      key,
    );
    expect(inFlight.statusCode).toBe(409);
    expect(inFlight.json().type).toBe(
      "https://restaurant-pos.app/errors/idempotency-in-progress",
    );
    expect(await storedStatus(tab.salesInstanceId)).toBe("Bill");
  });

  describe("responsible-only closing payment", () => {
    it("lets any on-duty employee pay in part but refuses their closing payment", async () => {
      const other = await makeMember(["Manager"]);
      const tab = await createStaffTab();
      await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 20,
      });

      const partial = await recordPayment(other, tab.salesInstanceId, 5);
      expect(partial.statusCode).toBe(201);
      expect(partial.json()).toMatchObject({
        outstandingBalance: 15,
        salesInstanceClosed: false,
      });
      expect(await storedStatus(tab.salesInstanceId)).toBe("Occupied");

      const closing = await recordPayment(other, tab.salesInstanceId, 15);
      expect(closing.statusCode).toBe(403);
      expect(isProblemDetails(closing)).toBe(true);
      expect(closing.json()).toMatchObject({
        detail: expect.stringMatching(/responsible/i),
      });
      expect(
        await Payment.countDocuments({ salesInstanceId: tab.salesInstanceId }),
      ).toBe(1);
      expect(await storedStatus(tab.salesInstanceId)).toBe("Occupied");

      const responsibleClosing = await recordPayment(
        responsible,
        tab.salesInstanceId,
        15,
      );
      expect(responsibleClosing.statusCode).toBe(201);
      expect(responsibleClosing.json()).toMatchObject({
        outstandingBalance: 0,
        salesInstanceClosed: true,
      });
      expect(await storedStatus(tab.salesInstanceId)).toBe("Closed");
    });

    it("refuses a closing payment from the owner when they are not responsible", async () => {
      const owner = await makeOnDutyOwner();
      const tab = await createStaffTab();
      await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 20,
      });

      const closing = await recordPayment(owner, tab.salesInstanceId, 20);

      expect(closing.statusCode).toBe(403);
      expect(isProblemDetails(closing)).toBe(true);
      expect(
        await Payment.countDocuments({ salesInstanceId: tab.salesInstanceId }),
      ).toBe(0);
      expect(await storedStatus(tab.salesInstanceId)).toBe("Occupied");
    });

    it("lets a non-responsible part-payment stand in a zero-decimal currency", async () => {
      const jpyBusiness = await createTestBusiness({
        tradeName: "Tokyo Counter",
        legalName: "Tokyo Counter LLC",
        email: "tokyo@restaurant.com",
        phoneNumber: "1234567890",
        taxNumber: `TAX-${new Types.ObjectId()}`,
        currencyTrade: "JPY",
        address: validAddress,
      });
      const jpyPoint = await SalesPoint.create({
        businessId: jpyBusiness._id,
        salesPointName: "Counter 1",
        salesPointType: "table",
        selfOrdering: false,
        qrCode: "d".repeat(64),
      });
      async function jpyMember(): Promise<TestActor> {
        const actor = await makeUser();
        await Employee.create({
          businessId: jpyBusiness._id,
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
      const jpyResponsible = await jpyMember();
      const jpyOther = await jpyMember();
      const jpyGood = await BusinessGood.create({
        businessId: jpyBusiness._id,
        name: "Sushi",
        keyword: "sushi",
        mainCategory: "Food",
        onMenu: true,
        available: true,
        sellingPrice: 20,
        costPrice: 5,
      });
      const instance = await SalesInstance.create({
        businessId: jpyBusiness._id,
        salesPointId: jpyPoint._id,
        dailyReferenceNumber: 1,
        guests: 1,
        salesInstanceStatus: "Occupied",
        openedByUserId: jpyResponsible.userId,
        openedAsRole: "employee",
        responsibleByUserId: jpyResponsible.userId,
      });
      const batch = await createTestBatch({
        businessId: jpyBusiness._id,
        salesInstanceId: instance._id,
        identificationCode: `JPY-${new Types.ObjectId().toString()}`,
        sentByUserId: jpyResponsible.userId,
      });
      await Order.create({
        businessId: jpyBusiness._id,
        salesInstanceId: instance._id,
        businessGoodId: jpyGood._id,
        batchId: batch._id,
        dailyReferenceNumber: 1,
        billingStatus: "Open",
        orderStatus: "Sent",
        orderGrossPrice: 20,
        orderNetPrice: 20,
        orderCostPrice: 5,
        createdByUserId: jpyResponsible.userId,
        createdAsRole: "employee",
      });

      // Amounts normalize to the whole yen: ¥19 is a part-payment that
      // stands even though the actor is not responsible, and the stored
      // amount is the integer that was applied.
      const partial = await recordPayment(jpyOther, instance._id, 19);
      expect(partial.statusCode).toBe(201);
      expect(partial.json()).toMatchObject({
        outstandingBalance: 1,
        salesInstanceClosed: false,
      });
      const storedPartial = await Payment.findOne({
        salesInstanceId: instance._id,
      }).lean();
      expect(storedPartial?.amount).toBe(19);
      expect(await storedStatus(instance._id)).toBe("Occupied");

      // A fractional ¥0.6 normalizes to the covering ¥1, so it is a
      // closing payment and refused for a non-responsible actor.
      const closing = await recordPayment(jpyOther, instance._id, 0.6);
      expect(closing.statusCode).toBe(403);
      expect(isProblemDetails(closing)).toBe(true);
      expect(await storedStatus(instance._id)).toBe("Occupied");

      // The responsible employee's ¥1.4 likewise normalizes to the ¥1
      // owed — stored as 1, never as an unrounded surplus.
      const responsibleClosing = await recordPayment(
        jpyResponsible,
        instance._id,
        1.4,
      );
      expect(responsibleClosing.statusCode).toBe(201);
      expect(responsibleClosing.json()).toMatchObject({
        outstandingBalance: 0,
        salesInstanceClosed: true,
      });
      const storedClosing = await Payment.findOne({
        salesInstanceId: instance._id,
        takenByUserId: jpyResponsible.userId,
      }).lean();
      expect(storedClosing?.amount).toBe(1);
    });

    it("refuses a closing payment while drafts are present, but not a partial", async () => {
      const tab = await createStaffTab();
      await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 20,
      });
      const draft = await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        orderStatus: "Draft",
        orderNetPrice: 5,
      });

      // A part-payment leaves the tab open, so the draft is unaffected.
      const partial = await recordPayment(responsible, tab.salesInstanceId, 10);
      expect(partial.statusCode).toBe(201);
      expect(await storedStatus(tab.salesInstanceId)).toBe("Occupied");

      // The covering payment would close the tab and strand the draft
      // (a closed tab accepts no sends): refused until it is dealt with.
      const closing = await recordPayment(responsible, tab.salesInstanceId, 10);
      expect(closing.statusCode).toBe(409);
      expect(isProblemDetails(closing)).toBe(true);
      expect(await storedStatus(tab.salesInstanceId)).toBe("Occupied");
      expect(
        await Payment.countDocuments({ salesInstanceId: tab.salesInstanceId }),
      ).toBe(1);

      await Order.deleteOne({ _id: draft._id });
      const afterRemoval = await recordPayment(
        responsible,
        tab.salesInstanceId,
        10,
      );
      expect(afterRemoval.statusCode).toBe(201);
      expect(await storedStatus(tab.salesInstanceId)).toBe("Closed");
    });

    it("refuses an amount that rounds below one minor unit", async () => {
      const tab = await createStaffTab();
      await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 20,
      });

      const response = await recordPayment(responsible, tab.salesInstanceId, 0.004);

      expect(response.statusCode).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
      expect(
        await Payment.countDocuments({ salesInstanceId: tab.salesInstanceId }),
      ).toBe(0);
      expect(await storedStatus(tab.salesInstanceId)).toBe("Occupied");
    });

    it("still records partial payments from an Occupied tab backend-side", async () => {
      const other = await makeMember(["Manager"]);
      const tab = await createStaffTab();
      await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 20,
      });

      const partial = await recordPayment(other, tab.salesInstanceId, 20 - 1);

      expect(partial.statusCode).toBe(201);
      expect(await storedStatus(tab.salesInstanceId)).toBe("Occupied");
    });
  });

  describe("zero-owed close", () => {
    function closeZeroOwed(
      actor: TestActor,
      salesInstanceId: Types.ObjectId,
      payload?: Record<string, unknown>,
      idempotencyKey?: string,
    ) {
      return getTestApp().then((app) =>
        app.inject({
          method: "POST",
          url: `/api/v1/salesInstances/${salesInstanceId}/closeZeroOwedBill`,
          headers: testRequestHeaders("POST", actor.auth, idempotencyKey),
          payload,
        }),
      );
    }

    async function storedInstance(salesInstanceId: Types.ObjectId) {
      return SalesInstance.findById(salesInstanceId)
        .select("salesInstanceStatus closedByUserId closedAt")
        .lean<{
          salesInstanceStatus: string;
          closedByUserId?: Types.ObjectId;
          closedAt?: Date;
        }>();
    }

    it("refuses a missing tab", async () => {
      const response = await closeZeroOwed(responsible, new Types.ObjectId());

      expect(response.statusCode).toBe(404);
      expect(isProblemDetails(response)).toBe(true);
    });

    it("closes an invitation-only bill with no payment and zeroes line tax", async () => {
      const tab = await createStaffTab({ salesInstanceStatus: "Bill" });
      const reservation = await Reservation.create({
        businessId,
        createdByUserId: responsible.userId,
        createdByRole: "employee",
        guestCount: 2,
        reservationStart: new Date(),
        reservationEnd: new Date(Date.now() + 60 * 60 * 1000),
        status: "Seated",
        salesInstanceId: tab.salesInstanceId,
      });
      const invited = await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 20,
        billingStatus: "Invitation",
        orderTaxAmount: 5,
      });
      const voided = await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 20,
        billingStatus: "Void",
        orderTaxAmount: 5,
      });

      const response = await closeZeroOwed(responsible, tab.salesInstanceId);

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        salesInstanceId: tab.salesInstanceId.toString(),
        salesInstanceStatus: "Closed",
        totalNetOwed: 0,
        totalSettled: 0,
        outstandingBalance: 0,
      });

      const stored = await storedInstance(tab.salesInstanceId);
      expect(stored?.salesInstanceStatus).toBe("Closed");
      expect(String(stored?.closedByUserId)).toBe(String(responsible.userId));
      expect(stored?.closedAt).toBeInstanceOf(Date);

      expect(
        await Payment.countDocuments({ salesInstanceId: tab.salesInstanceId }),
      ).toBe(0);

      for (const line of [invited, voided]) {
        const storedLine = await Order.findById(line._id)
          .select("billingStatus orderTaxAmount orderTipTaxAmount")
          .lean<{
            billingStatus: string;
            orderTaxAmount?: number;
            orderTipTaxAmount?: number;
          }>();
        expect(storedLine?.orderTaxAmount).toBe(0);
        expect(storedLine?.orderTipTaxAmount).toBe(0);
      }
      expect(invited.billingStatus).toBe("Invitation");

      const storedReservation = await Reservation.findById(reservation._id)
        .select("status")
        .lean<{ status: string }>();
      expect(storedReservation?.status).toBe("Completed");
    });

    it("closes a fully discounted bill, marking chargeable lines Paid", async () => {
      const tab = await createStaffTab({ salesInstanceStatus: "Bill" });
      const discounted = await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 0,
      });

      const response = await closeZeroOwed(responsible, tab.salesInstanceId);

      expect(response.statusCode).toBe(200);
      const storedLine = await Order.findById(discounted._id)
        .select("billingStatus orderTaxAmount")
        .lean<{ billingStatus: string; orderTaxAmount?: number }>();
      expect(storedLine).toMatchObject({
        billingStatus: "Paid",
        orderTaxAmount: 0,
      });
      expect(
        await Payment.countDocuments({ salesInstanceId: tab.salesInstanceId }),
      ).toBe(0);
    });

    it("closes a zero-owed bill that already recorded a partial payment", async () => {
      const tab = await createStaffTab({ salesInstanceStatus: "Bill" });
      await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 20,
        billingStatus: "Invitation",
      });
      // A part-payment taken before the line was invited away: the act
      // creates no new Payment, but an existing one does not block it —
      // no positive payment could ever settle a zero balance.
      await Payment.create({
        businessId,
        salesInstanceId: tab.salesInstanceId,
        paymentMethodType: "Cash",
        methodBranch: "Cash",
        amount: 5,
        takenByUserId: responsible.userId,
        takenByCapacity: "employee",
        takenAt: new Date(),
        status: "settled",
      });

      const response = await closeZeroOwed(responsible, tab.salesInstanceId);

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        salesInstanceStatus: "Closed",
        totalSettled: 5,
        outstandingBalance: 0,
      });
      expect(
        await Payment.countDocuments({ salesInstanceId: tab.salesInstanceId }),
      ).toBe(1);
    });

    it("refuses when the bill still owes money", async () => {
      const tab = await createStaffTab({ salesInstanceStatus: "Bill" });
      const line = await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 20,
      });

      const response = await closeZeroOwed(responsible, tab.salesInstanceId);

      expect(response.statusCode).toBe(409);
      expect(isProblemDetails(response)).toBe(true);
      expect(await storedStatus(tab.salesInstanceId)).toBe("Bill");
      const storedLine = await Order.findById(line._id)
        .select("billingStatus")
        .lean<{ billingStatus: string }>();
      expect(storedLine?.billingStatus).toBe("Open");
    });

    it("refuses with no committed orders and refuses while drafts remain", async () => {
      const empty = await createStaffTab({ salesInstanceStatus: "Bill" });
      const emptyResponse = await closeZeroOwed(
        responsible,
        empty.salesInstanceId,
      );
      expect(emptyResponse.statusCode).toBe(409);
      expect(isProblemDetails(emptyResponse)).toBe(true);
      expect(await storedStatus(empty.salesInstanceId)).toBe("Bill");

      const withDraft = await createStaffTab({
        salesInstanceStatus: "Bill",
      });
      await createOrderFor({
        salesInstanceId: withDraft.salesInstanceId,
        batchId: withDraft.batchId,
        orderNetPrice: 20,
        billingStatus: "Invitation",
      });
      await createOrderFor({
        salesInstanceId: withDraft.salesInstanceId,
        orderNetPrice: 10,
        orderStatus: "Draft",
      });
      const draftResponse = await closeZeroOwed(
        responsible,
        withDraft.salesInstanceId,
      );
      expect(draftResponse.statusCode).toBe(409);
      expect(isProblemDetails(draftResponse)).toBe(true);
      expect(await storedStatus(withDraft.salesInstanceId)).toBe("Bill");
    });

    it("refuses a non-responsible actor, including the owner", async () => {
      const tab = await createStaffTab({ salesInstanceStatus: "Bill" });
      await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 20,
        billingStatus: "Invitation",
      });

      const other = await makeMember(["Manager"]);
      const otherResponse = await closeZeroOwed(other, tab.salesInstanceId);
      expect(otherResponse.statusCode).toBe(403);
      expect(isProblemDetails(otherResponse)).toBe(true);

      const owner = await makeOnDutyOwner();
      const ownerResponse = await closeZeroOwed(owner, tab.salesInstanceId);
      expect(ownerResponse.statusCode).toBe(403);
      expect(isProblemDetails(ownerResponse)).toBe(true);

      expect(await storedStatus(tab.salesInstanceId)).toBe("Bill");
    });

    it("replays a completed non-responsible zero-owed close refusal", async () => {
      const other = await makeMember(["Manager"]);
      const tab = await createStaffTab({ salesInstanceStatus: "Bill" });
      await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 20,
        billingStatus: "Invitation",
      });
      const key = "close-zero-declined-once";
      const app = await getTestApp();

      await expectForbiddenDeclineReplay({
        inject: (options) => app.inject(options),
        request: {
          method: "POST",
          url: `/api/v1/salesInstances/${tab.salesInstanceId}/closeZeroOwedBill`,
          authorization: other.auth,
        },
        key,
        expectedDetail: /responsible employee/i,
        beforeReplay: async () => {
          expect(await storedStatus(tab.salesInstanceId)).toBe("Bill");
          await SalesInstance.findByIdAndUpdate(tab.salesInstanceId, {
            $set: { responsibleByUserId: other.userId },
          });
        },
      });
      expect(await storedStatus(tab.salesInstanceId)).toBe("Bill");

      const newAttempt = await closeZeroOwed(
        other,
        tab.salesInstanceId,
        undefined,
        "close-zero-declined-new",
      );
      expect(newAttempt.statusCode, newAttempt.body).toBe(200);
      expect(await storedStatus(tab.salesInstanceId)).toBe("Closed");
    });

    it("refuses an off-duty responsible employee", async () => {
      const offDutyResponsible = await makeMember(["Manager"], false);
      const tab = await createStaffTab({
        salesInstanceStatus: "Bill",
        responsibleByUserId: offDutyResponsible.userId,
      });
      await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 20,
        billingStatus: "Invitation",
      });

      const response = await closeZeroOwed(
        offDutyResponsible,
        tab.salesInstanceId,
      );

      expect(response.statusCode).toBe(403);
      expect(isProblemDetails(response)).toBe(true);
      expect(await storedStatus(tab.salesInstanceId)).toBe("Bill");
    });

    it("refuses a closed tab, a customer-opened tab, and a client status", async () => {
      const closed = await createStaffTab({
        salesInstanceStatus: "Closed",
      });
      await createOrderFor({
        salesInstanceId: closed.salesInstanceId,
        batchId: closed.batchId,
        orderNetPrice: 20,
        billingStatus: "Invitation",
      });
      const closedResponse = await closeZeroOwed(
        responsible,
        closed.salesInstanceId,
      );
      expect(closedResponse.statusCode).toBe(409);
      expect(isProblemDetails(closedResponse)).toBe(true);

      const customerTab = await createStaffTab({
        salesInstanceStatus: "Bill",
        openedAsRole: "customer",
      });
      await createOrderFor({
        salesInstanceId: customerTab.salesInstanceId,
        batchId: customerTab.batchId,
        orderNetPrice: 20,
        billingStatus: "Invitation",
      });
      const customerResponse = await closeZeroOwed(
        responsible,
        customerTab.salesInstanceId,
      );
      expect(customerResponse.statusCode).toBe(409);
      expect(isProblemDetails(customerResponse)).toBe(true);
      expect(await storedStatus(customerTab.salesInstanceId)).toBe("Bill");

      const clientStatus = await closeZeroOwed(
        responsible,
        customerTab.salesInstanceId,
        { salesInstanceStatus: "Closed" },
      );
      expect(clientStatus.statusCode).toBe(400);
      expect(isProblemDetails(clientStatus)).toBe(true);
    });

    it("requires an Idempotency-Key to close a zero-owed bill and replays the first close", async () => {
      const tab = await createStaffTab({ salesInstanceStatus: "Bill" });
      await createOrderFor({
        salesInstanceId: tab.salesInstanceId,
        batchId: tab.batchId,
        orderNetPrice: 20,
        billingStatus: "Invitation",
      });
      const url = `/api/v1/salesInstances/${tab.salesInstanceId}/closeZeroOwedBill`;

      const missingKey = await getTestApp().then((app) =>
        app.inject({
          method: "POST",
          url,
          headers: { authorization: responsible.auth },
        }),
      );
      expect(missingKey.statusCode).toBe(400);
      expect(isProblemDetails(missingKey)).toBe(true);
      expect(await storedStatus(tab.salesInstanceId)).toBe("Bill");

      const key = "close-zero-owed-retry";
      const first = await closeZeroOwed(
        responsible,
        tab.salesInstanceId,
        undefined,
        key,
      );
      expect(first.statusCode, first.body).toBe(200);
      expect(first.headers["idempotency-key"]).toBe(key);
      expect(first.json().receipt).toBeTruthy();

      const retry = await closeZeroOwed(
        responsible,
        tab.salesInstanceId,
        undefined,
        key,
      );
      expect(retry.statusCode, retry.body).toBe(200);
      expect(retry.headers["idempotency-key"]).toBe(key);
      expect(retry.json()).toEqual(first.json());
      expect(await storedStatus(tab.salesInstanceId)).toBe("Closed");
      expect(
        await Payment.countDocuments({ salesInstanceId: tab.salesInstanceId }),
      ).toBe(0);

      await markAttemptInFlight(key);
      const inFlight = await closeZeroOwed(
        responsible,
        tab.salesInstanceId,
        undefined,
        key,
      );
      expect(inFlight.statusCode).toBe(409);
      expect(inFlight.json().type).toBe(
        "https://restaurant-pos.app/errors/idempotency-in-progress",
      );

      const newAttempt = await closeZeroOwed(
        responsible,
        tab.salesInstanceId,
        undefined,
        "close-zero-new-attempt",
      );
      expect(newAttempt.statusCode).toBe(409);
      expect(isProblemDetails(newAttempt)).toBe(true);
    });
  });
});
