/**
 * Tab responsibility handover — request / accept / decline / cancel on an open
 * staff tab, the pending cardinality and stale-accept rules, on-duty guards,
 * and the Tab handover requested/decided in-app notifications.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { Types } from "mongoose";

import { generateTestToken, getTestApp } from "../setup.ts";
import AttemptIdempotency from "../../src/models/attemptIdempotency.ts";
import Employee from "../../src/models/employee.ts";
import Notification from "../../src/models/notification.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import SalesPoint from "../../src/models/salesPoint.ts";
import TabHandoverRequest from "../../src/models/tabHandoverRequest.ts";
import User from "../../src/models/user.ts";
import {
  createTestBusiness,
  createTestOwnerCompany,
} from "../helpers/fixtures.ts";
import { testRequestHeaders } from "../helpers/idempotency.ts";
import { isProblemDetails } from "../helpers/problemDetails.ts";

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

function isJson(response: { headers: Record<string, unknown> }): boolean {
  return String(response.headers["content-type"]).includes("application/json");
}

describe("Tab responsibility handover", () => {
  let businessId: Types.ObjectId;
  let ownerUserId: Types.ObjectId;
  let tableId: Types.ObjectId;

  async function makeUser(firstName = "Test", lastName = "User"): Promise<TestActor> {
    const userId = new Types.ObjectId();
    const email = `user-${userId}@test.com`;
    await User.create({
      _id: userId,
      personalDetails: { email, firstName, lastName },
    });
    const auth = await generateTestToken({
      id: userId.toString(),
      email,
      type: "user",
      role: "Customer",
    });
    return { userId, auth };
  }

  async function makeMember(
    roles: string[],
    onDuty = true,
    firstName = "Test",
  ): Promise<TestActor> {
    const actor = await makeUser(firstName, "User");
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

  beforeEach(async () => {
    const owner = await createTestOwnerCompany();
    ownerUserId = owner.user._id;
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
      qrCode: "a".repeat(64),
    });
    tableId = table._id;
  });

  async function openTab(
    opener: TestActor,
    pointId: Types.ObjectId = tableId,
  ): Promise<Types.ObjectId> {
    const app = await getTestApp();
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/salesInstances",
      headers: testRequestHeaders("POST", opener.auth),
      payload: {
        salesPointId: pointId.toString(),
        guests: 2,
        businessId: businessId.toString(),
        clientName: "Ada",
      },
    });
    expect(response.statusCode).toBe(201);
    const opened = await SalesInstance.findOne({ salesPointId: pointId }).lean<{
      _id: Types.ObjectId;
    }>();
    expect(opened).toBeTruthy();
    return opened!._id;
  }

  function handoverUrl(
    salesInstanceId: Types.ObjectId,
    action: "request" | "accept" | "decline" | "cancel",
  ): string {
    return `/api/v1/salesInstances/${salesInstanceId}/handover/${action}`;
  }

  it("an on-duty employee can request a handover, notified to the responsible employee", async () => {
    const owner = await makeMember(["Manager"]);
    const requester = await makeMember(["Manager"]);
    const app = await getTestApp();
    const salesInstanceId = await openTab(owner);

    const response = await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "request"),
      headers: testRequestHeaders("POST", requester.auth),
    });

    expect(response.statusCode).toBe(201);
    expect(isJson(response)).toBe(true);

    const pending = await TabHandoverRequest.findOne({
      salesInstanceId,
      status: "pending",
    }).lean();
    expect(pending).toBeTruthy();
    expect(String(pending?.requesterUserId)).toBe(String(requester.userId));
    expect(String(pending?.responsibleByUserId)).toBe(String(owner.userId));

    const notification = await Notification.findOne({
      "content.key": "notifications.templates.tabHandoverRequested",
    }).lean<{ _id: Types.ObjectId; customersRecipientsIds: Types.ObjectId[]; content: { params: Record<string, unknown> } }>();
    expect(notification).toBeTruthy();
    expect(
      (notification?.customersRecipientsIds ?? []).map(String),
    ).toContain(String(owner.userId));
    expect(
      (notification?.customersRecipientsIds ?? []).map(String),
    ).not.toContain(String(requester.userId));
    expect(notification?.content.params.requesterName).toBe("Test User");
    expect(notification?.content.params.tabLabel).toBe("Table 1");

    const ownerInbox = await User.findById(owner.userId)
      .select("notifications")
      .lean<{ notifications?: { notificationId: Types.ObjectId }[] }>();
    expect(
      (ownerInbox?.notifications ?? []).some(
        (entry) => String(entry.notificationId) === String(notification?._id),
      ),
    ).toBe(true);
  });

  it("rejects requesting one's own tab", async () => {
    const owner = await makeMember(["Manager"]);
    const app = await getTestApp();
    const salesInstanceId = await openTab(owner);

    const response = await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "request"),
      headers: testRequestHeaders("POST", owner.auth),
    });

    expect(response.statusCode).toBe(409);
    expect(isProblemDetails(response)).toBe(true);
    expect(response.json()).toMatchObject({
      status: 409,
      detail: "You are already the responsible employee for this staff tab.",
    });
  });

  it("refuses a request while another request is pending, but not after a decision", async () => {
    const owner = await makeMember(["Manager"]);
    const requester = await makeMember(["Manager"]);
    const other = await makeMember(["Manager"]);
    const app = await getTestApp();
    const salesInstanceId = await openTab(owner);

    const first = await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "request"),
      headers: testRequestHeaders("POST", requester.auth),
    });
    expect(first.statusCode).toBe(201);

    const second = await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "request"),
      headers: testRequestHeaders("POST", other.auth),
    });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({
      detail: "A handover request is already pending for this staff tab.",
    });

    const declined = await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "decline"),
      headers: testRequestHeaders("POST", owner.auth),
    });
    expect(declined.statusCode).toBe(200);

    const afterDecision = await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "request"),
      headers: testRequestHeaders("POST", other.auth),
    });
    expect(afterDecision.statusCode).toBe(201);
  });

  it("requires both the requester and the responsible employee to be on duty", async () => {
    const owner = await makeMember(["Manager"]);
    const offDuty = await makeMember(["Manager"], false);
    const requester = await makeMember(["Manager"]);
    const app = await getTestApp();
    const salesInstanceId = await openTab(owner);

    const offDutyRequest = await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "request"),
      headers: testRequestHeaders("POST", offDuty.auth),
    });
    expect(offDutyRequest.statusCode).toBe(403);

    // Turn the responsible employee off duty: the on-duty requester is refused.
    await Employee.updateOne({ userId: owner.userId }, { onDuty: false });
    const response = await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "request"),
      headers: testRequestHeaders("POST", requester.auth),
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      detail: "The tab's responsible employee is not on duty.",
    });
  });

  it("accept moves responsibility to the requester and notifies them", async () => {
    const owner = await makeMember(["Manager"]);
    const requester = await makeMember(["Manager"]);
    const app = await getTestApp();
    const salesInstanceId = await openTab(owner);

    await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "request"),
      headers: testRequestHeaders("POST", requester.auth),
    });

    const accepted = await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "accept"),
      headers: testRequestHeaders("POST", owner.auth),
    });
    expect(accepted.statusCode).toBe(200);

    const instance = await SalesInstance.findById(salesInstanceId)
      .select("responsibleByUserId")
      .lean<{ responsibleByUserId: Types.ObjectId }>();
    expect(String(instance?.responsibleByUserId)).toBe(String(requester.userId));

    const request = await TabHandoverRequest.findOne({
      salesInstanceId,
      requesterUserId: requester.userId,
    }).lean();
    expect(request?.status).toBe("accepted");

    const notification = await Notification.findOne({
      "content.key": "notifications.templates.tabHandoverDecided",
    }).lean<{ _id: Types.ObjectId; customersRecipientsIds: Types.ObjectId[]; content: { params: Record<string, unknown> } }>();
    expect(notification).toBeTruthy();
    expect(
      (notification?.customersRecipientsIds ?? []).map(String),
    ).toContain(String(requester.userId));
    expect(notification?.content.params.outcome).toBe("accepted");
  });

  it("refuses a stale accept when the acceptor is no longer responsible", async () => {
    const owner = await makeMember(["Manager"]);
    const requester = await makeMember(["Manager"]);
    const app = await getTestApp();
    const salesInstanceId = await openTab(owner);

    await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "request"),
      headers: testRequestHeaders("POST", requester.auth),
    });

    // Responsibility moves away from the original owner before accept.
    await SalesInstance.updateOne(
      { _id: salesInstanceId },
      { $set: { responsibleByUserId: ownerUserId } },
    );

    const stale = await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "accept"),
      headers: testRequestHeaders("POST", owner.auth),
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({
      detail: "You are no longer the responsible employee for this staff tab.",
    });
  });

  it("decline is a no-op on responsibility and notifies the requester", async () => {
    const owner = await makeMember(["Manager"]);
    const requester = await makeMember(["Manager"]);
    const app = await getTestApp();
    const salesInstanceId = await openTab(owner);

    await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "request"),
      headers: testRequestHeaders("POST", requester.auth),
    });

    const declined = await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "decline"),
      headers: testRequestHeaders("POST", owner.auth),
    });
    expect(declined.statusCode).toBe(200);

    const instance = await SalesInstance.findById(salesInstanceId)
      .select("responsibleByUserId")
      .lean<{ responsibleByUserId: Types.ObjectId }>();
    expect(String(instance?.responsibleByUserId)).toBe(String(owner.userId));

    const request = await TabHandoverRequest.findOne({
      salesInstanceId,
      requesterUserId: requester.userId,
    }).lean();
    expect(request?.status).toBe("declined");

    const notification = await Notification.findOne({
      "content.key": "notifications.templates.tabHandoverDecided",
    }).lean<{ _id: Types.ObjectId; customersRecipientsIds: Types.ObjectId[]; content: { params: Record<string, unknown> } }>();
    expect(notification?.content.params.outcome).toBe("declined");
    expect(
      (notification?.customersRecipientsIds ?? []).map(String),
    ).toContain(String(requester.userId));
  });

  it("the requester may cancel while pending, notified as cancelled", async () => {
    const owner = await makeMember(["Manager"]);
    const requester = await makeMember(["Manager"]);
    const peer = await makeMember(["Manager"]);
    const app = await getTestApp();
    const salesInstanceId = await openTab(owner);

    await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "request"),
      headers: testRequestHeaders("POST", requester.auth),
    });

    // A peer cannot cancel someone else's request.
    const peerCancel = await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "cancel"),
      headers: testRequestHeaders("POST", peer.auth),
    });
    expect(peerCancel.statusCode).toBe(409);

    const cancelled = await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "cancel"),
      headers: testRequestHeaders("POST", requester.auth),
    });
    expect(cancelled.statusCode).toBe(200);

    const request = await TabHandoverRequest.findOne({
      salesInstanceId,
      requesterUserId: requester.userId,
    }).lean();
    expect(request?.status).toBe("cancelled");

    const notification = await Notification.findOne({
      "content.key": "notifications.templates.tabHandoverDecided",
    }).lean<{ _id: Types.ObjectId; customersRecipientsIds: Types.ObjectId[]; content: { params: Record<string, unknown> } }>();
    expect(notification?.content.params.outcome).toBe("cancelled");
    expect(
      (notification?.customersRecipientsIds ?? []).map(String),
    ).toContain(String(requester.userId));
  });

  it("de-livens the owner's accept/decline control once the request is decided", async () => {
    const owner = await makeMember(["Manager"]);
    const requester = await makeMember(["Manager"]);
    const app = await getTestApp();
    const salesInstanceId = await openTab(owner);

    await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "request"),
      headers: testRequestHeaders("POST", requester.auth),
    });

    type InboxEntry = {
      content: { key?: string; params?: Record<string, unknown> };
      handoverPending?: boolean;
    };

    const pendingInbox = await app.inject({
      method: "GET",
      url: "/api/v1/notifications/inbox",
      headers: { authorization: owner.auth },
    });
    expect(pendingInbox.statusCode).toBe(200);
    const pendingRequested = (pendingInbox.json().items as InboxEntry[]).find(
      (item) => item.content?.key === "notifications.templates.tabHandoverRequested",
    );
    expect(pendingRequested?.handoverPending).toBe(true);

    await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "decline"),
      headers: testRequestHeaders("POST", owner.auth),
    });

    const decidedInbox = await app.inject({
      method: "GET",
      url: "/api/v1/notifications/inbox",
      headers: { authorization: owner.auth },
    });
    expect(decidedInbox.statusCode).toBe(200);
    const decidedRequested = (decidedInbox.json().items as InboxEntry[]).find(
      (item) => item.content?.key === "notifications.templates.tabHandoverRequested",
    );
    expect(decidedRequested?.handoverPending).toBe(false);
  });

  it("exposes the open tab's responsible employee on the POS list", async () => {
    const owner = await makeMember(["Manager"], true, "Ada");
    const peer = await makeMember(["Manager"]);
    const app = await getTestApp();
    await openTab(owner);

    const response = await app.inject({
      method: "GET",
      url: `/api/v1/business/${businessId}/sales-points/pos`,
      headers: { authorization: peer.auth },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json() as Array<{
      salesPointName: string;
      available: boolean;
      openTab?: {
        salesInstanceId: string;
        responsibleByUserId: string;
        responsibleEmployeeName?: string;
      };
    }>;
    const table = body.find((point) => point.salesPointName === "Table 1");
    expect(table).toMatchObject({
      available: false,
      openTab: {
        responsibleByUserId: String(owner.userId),
        responsibleEmployeeName: "Ada User",
      },
    });
    expect(table?.openTab?.salesInstanceId).toBeTruthy();
  });

  it("requires an Idempotency-Key on every handover act", async () => {
    const owner = await makeMember(["Manager"]);
    const requester = await makeMember(["Manager"]);
    const app = await getTestApp();
    const salesInstanceId = await openTab(owner);

    for (const [action, actor] of [
      ["request", requester],
      ["accept", owner],
      ["decline", owner],
      ["cancel", requester],
    ] as const) {
      const response = await app.inject({
        method: "POST",
        url: handoverUrl(salesInstanceId, action),
        headers: { authorization: actor.auth },
      });
      expect(response.statusCode).toBe(400);
      expect(isProblemDetails(response)).toBe(true);
    }
    expect(
      await TabHandoverRequest.countDocuments({ salesInstanceId }),
    ).toBe(0);
  });

  it("replays a handover request retry without a second pending request or notification", async () => {
    const owner = await makeMember(["Manager"]);
    const requester = await makeMember(["Manager"]);
    const app = await getTestApp();
    const salesInstanceId = await openTab(owner);
    const key = "handover-request-retry";
    const headers = testRequestHeaders("POST", requester.auth, key);

    const first = await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "request"),
      headers,
    });
    expect(first.statusCode, first.body).toBe(201);
    expect(first.headers["idempotency-key"]).toBe(key);

    const retry = await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "request"),
      headers,
    });
    expect(retry.statusCode, retry.body).toBe(201);
    expect(retry.headers["idempotency-key"]).toBe(key);
    expect(retry.json()).toEqual(first.json());
    expect(
      await TabHandoverRequest.countDocuments({
        salesInstanceId,
        status: "pending",
      }),
    ).toBe(1);
    expect(
      await Notification.countDocuments({
        "content.key": "notifications.templates.tabHandoverRequested",
      }),
    ).toBe(1);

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
    const inFlight = await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "request"),
      headers,
    });
    expect(inFlight.statusCode).toBe(409);
    expect(inFlight.json().type).toBe(
      "https://restaurant-pos.app/errors/idempotency-in-progress",
    );
    expect(
      await Notification.countDocuments({
        "content.key": "notifications.templates.tabHandoverRequested",
      }),
    ).toBe(1);
  });

  it("replays a handover accept retry after responsibility already moved", async () => {
    const owner = await makeMember(["Manager"]);
    const requester = await makeMember(["Manager"]);
    const app = await getTestApp();
    const salesInstanceId = await openTab(owner);
    await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "request"),
      headers: testRequestHeaders("POST", requester.auth, "accept-flow-request"),
    });
    const key = "handover-accept-retry";
    const headers = testRequestHeaders("POST", owner.auth, key);

    const first = await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "accept"),
      headers,
    });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.headers["idempotency-key"]).toBe(key);

    const retry = await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "accept"),
      headers,
    });
    expect(retry.statusCode, retry.body).toBe(200);
    expect(retry.json()).toEqual(first.json());

    const instance = await SalesInstance.findById(salesInstanceId)
      .select("responsibleByUserId")
      .lean<{ responsibleByUserId: Types.ObjectId }>();
    expect(String(instance?.responsibleByUserId)).toBe(String(requester.userId));
    expect(
      await Notification.countDocuments({
        "content.key": "notifications.templates.tabHandoverDecided",
      }),
    ).toBe(1);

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
    const inFlight = await app.inject({
      method: "POST",
      url: handoverUrl(salesInstanceId, "accept"),
      headers,
    });
    expect(inFlight.statusCode).toBe(409);
    expect(inFlight.json().type).toBe(
      "https://restaurant-pos.app/errors/idempotency-in-progress",
    );
  });

  it("replays handover decline and cancel retries without a duplicate outcome", async () => {
    const owner = await makeMember(["Manager"]);
    const requester = await makeMember(["Manager"]);
    const app = await getTestApp();

    const declinedTab = await openTab(owner);
    await app.inject({
      method: "POST",
      url: handoverUrl(declinedTab, "request"),
      headers: testRequestHeaders("POST", requester.auth, "decline-flow-request"),
    });
    const declineKey = "handover-decline-retry";
    const declineHeaders = testRequestHeaders("POST", owner.auth, declineKey);
    const declined = await app.inject({
      method: "POST",
      url: handoverUrl(declinedTab, "decline"),
      headers: declineHeaders,
    });
    expect(declined.statusCode, declined.body).toBe(200);
    const declinedRetry = await app.inject({
      method: "POST",
      url: handoverUrl(declinedTab, "decline"),
      headers: declineHeaders,
    });
    expect(declinedRetry.statusCode, declinedRetry.body).toBe(200);
    expect(declinedRetry.json()).toEqual(declined.json());
    await AttemptIdempotency.updateOne(
      { key: declineKey },
      {
        $set: { state: "pending" },
        $unset: {
          responseStatus: 1,
          responseBody: 1,
          responseContentType: 1,
        },
      },
    );
    const declinedInFlight = await app.inject({
      method: "POST",
      url: handoverUrl(declinedTab, "decline"),
      headers: declineHeaders,
    });
    expect(declinedInFlight.statusCode).toBe(409);
    expect(declinedInFlight.json().type).toBe(
      "https://restaurant-pos.app/errors/idempotency-in-progress",
    );

    const cancelPoint = await SalesPoint.create({
      businessId,
      salesPointName: "Table 2",
      salesPointType: "table",
      selfOrdering: false,
      qrCode: "d".repeat(64),
    });
    const cancelledTab = await openTab(requester, cancelPoint._id);
    await app.inject({
      method: "POST",
      url: handoverUrl(cancelledTab, "request"),
      headers: testRequestHeaders("POST", owner.auth, "cancel-flow-request"),
    });
    const cancelKey = "handover-cancel-retry";
    const cancelHeaders = testRequestHeaders("POST", owner.auth, cancelKey);
    const cancelled = await app.inject({
      method: "POST",
      url: handoverUrl(cancelledTab, "cancel"),
      headers: cancelHeaders,
    });
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    const cancelledRetry = await app.inject({
      method: "POST",
      url: handoverUrl(cancelledTab, "cancel"),
      headers: cancelHeaders,
    });
    expect(cancelledRetry.statusCode, cancelledRetry.body).toBe(200);
    expect(cancelledRetry.json()).toEqual(cancelled.json());
    await AttemptIdempotency.updateOne(
      { key: cancelKey },
      {
        $set: { state: "pending" },
        $unset: {
          responseStatus: 1,
          responseBody: 1,
          responseContentType: 1,
        },
      },
    );
    const cancelledInFlight = await app.inject({
      method: "POST",
      url: handoverUrl(cancelledTab, "cancel"),
      headers: cancelHeaders,
    });
    expect(cancelledInFlight.statusCode).toBe(409);
    expect(cancelledInFlight.json().type).toBe(
      "https://restaurant-pos.app/errors/idempotency-in-progress",
    );
  });

});
