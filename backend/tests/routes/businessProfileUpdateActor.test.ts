/**
 * Actor classification for BUSINESS_PROFILE_UPDATED.
 *
 * The actor source is part of the communications payload, so these tests mock
 * the dispatch seam and exercise the real PATCH route through Fastify inject.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { Types } from "mongoose";
import { generateTestToken, getTestApp } from "../setup.ts";
import User from "../../src/models/user.ts";
import Employee from "../../src/models/employee.ts";
import Business from "../../src/models/business.ts";
import {
  createTestBusiness,
  createTestEmployeeMembership,
  createTestOwnerCompany,
} from "../helpers/fixtures.ts";
import {
  markAttemptInFlight,
  testRequestHeaders,
} from "../helpers/idempotency.ts";

const dispatchEventMock = vi.hoisted(() => vi.fn());
vi.mock("../../src/communications/dispatchEvent.ts", () => ({
  default: dispatchEventMock,
}));

const validAddress = {
  country: "USA",
  state: "CA",
  city: "Los Angeles",
  street: "Main St",
  buildingNumber: "123",
  postCode: "90001",
};

async function ownerAuthForBusiness(): Promise<{
  auth: string;
  businessId: string;
  userId: Types.ObjectId;
}> {
  const { user, company } = await createTestOwnerCompany();
  const business = await createTestBusiness({
    companyId: company._id,
    tradeName: "Actor Test Venue",
    currencyTrade: "USD",
    address: validAddress,
  });
  const auth = await generateTestToken({
    id: user._id.toString(),
    email: user.personalDetails.email,
    type: "user",
    role: "Customer",
  });
  return { auth, businessId: business._id.toString(), userId: user._id };
}

async function membershipAuthForBusiness(
  businessId: Types.ObjectId,
  roles: string[],
): Promise<string> {
  const userId = new Types.ObjectId();
  const email = `actor-${userId}@test.com`;
  await User.create({
    _id: userId,
    personalDetails: {
      email,
      firstName: "Actor",
      lastName: "Member",
    },
  });
  const employee = await Employee.create({
    businessId,
    userId,
    allEmployeeRoles: roles,
    currentShiftRole: roles[0],
    taxNumber: `EMP-${new Types.ObjectId()}`,
    joinDate: new Date(),
    vacationDaysPerYear: 20,
    active: true,
  });
  return generateTestToken({
    id: userId.toString(),
    email,
    type: "user",
    role: roles[0],
    businessId: businessId.toString(),
    employeeId: employee._id.toString(),
    canLogAsEmployee: true,
  });
}

async function patchField(
  auth: string,
  businessId: string,
  fieldName: string,
  value: string,
  idempotencyKey?: string,
) {
  const app = await getTestApp();
  const boundary = "----formdata";
  const payload = [
    `--${boundary}`,
    `Content-Disposition: form-data; name="${fieldName}"\r\n\r\n${value}`,
    `--${boundary}--`,
  ].join("\r\n");
  const response = await app.inject({
    method: "PATCH",
    url: `/api/v1/business/${businessId}`,
    headers: {
      "content-type": `multipart/form-data; boundary=${boundary}`,
      ...testRequestHeaders("PATCH", auth, idempotencyKey),
    },
    payload,
  });
  return response;
}

async function patchProfile(
  auth: string,
  businessId: string,
  tradeName: string,
) {
  return patchField(auth, businessId, "tradeName", tradeName);
}

function dispatchedActorSource(): string | undefined {
  const call = dispatchEventMock.mock.calls.at(-1);
  const eventPayload = call?.[1] as
    | { actor?: { source?: string } }
    | undefined;
  return eventPayload?.actor?.source;
}

describe("PATCH business profile actor classification", () => {
  beforeEach(() => {
    dispatchEventMock.mockClear();
    dispatchEventMock.mockResolvedValue(undefined);
  });

  it("classifies an owning caller as business owner", async () => {
    const { auth, businessId } = await ownerAuthForBusiness();

    const response = await patchProfile(auth, businessId, "Owner Updated");

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("application/json");
    expect(response.json()).toEqual({
      message: "Business updated successfully",
    });
    expect(dispatchEventMock).toHaveBeenCalledTimes(1);
    expect(dispatchEventMock.mock.calls[0]?.[0]).toBe(
      "BUSINESS_PROFILE_UPDATED",
    );
    expect(dispatchedActorSource()).toBe("businessOwner");
  });

  it("replays a same-key profile save and dispatches one profile-change notice", async () => {
    const { auth, businessId } = await ownerAuthForBusiness();
    const key = "profile-save-retry";

    const first = await patchField(
      auth,
      businessId,
      "tradeName",
      "Retry Updated",
      key,
    );
    expect(first.statusCode).toBe(200);
    expect(first.headers["idempotency-key"]).toBe(key);
    expect(dispatchEventMock).toHaveBeenCalledTimes(1);

    const retry = await patchField(
      auth,
      businessId,
      "tradeName",
      "Retry Updated",
      key,
    );
    expect(retry.statusCode).toBe(200);
    expect(retry.headers["idempotency-key"]).toBe(key);
    expect(retry.body).toBe(first.body);
    expect(dispatchEventMock).toHaveBeenCalledTimes(1);
    const stored = await Business.findById(businessId).lean();
    expect(stored?.tradeName).toBe("Retry Updated");

    const changed = await patchField(
      auth,
      businessId,
      "tradeName",
      "Different Payload",
      key,
    );
    expect(changed.statusCode).toBe(409);
    expect(changed.headers["content-type"]).toContain(
      "application/problem+json",
    );
    expect(changed.json().type).toBe(
      "https://restaurant-pos.app/errors/conflict",
    );
    expect(dispatchEventMock).toHaveBeenCalledTimes(1);
    const unchanged = await Business.findById(businessId).lean();
    expect(unchanged?.tradeName).toBe("Retry Updated");

    await markAttemptInFlight(key);
    const inFlight = await patchField(
      auth,
      businessId,
      "tradeName",
      "Retry Updated",
      key,
    );
    expect(inFlight.statusCode).toBe(409);
    expect(inFlight.json().type).toBe(
      "https://restaurant-pos.app/errors/idempotency-in-progress",
    );
    expect(dispatchEventMock).toHaveBeenCalledTimes(1);
  });

  it("replays a same-key profile save with reordered multipart fields", async () => {
    const { auth, businessId } = await ownerAuthForBusiness();
    const app = await getTestApp();
    const key = "profile-save-reordered";
    const payloadFor = (boundary: string, fields: Array<[string, string]>) =>
      [
        ...fields.flatMap(([name, value]) => [
          `--${boundary}`,
          `Content-Disposition: form-data; name="${name}"\r\n\r\n${value}`,
        ]),
        `--${boundary}--`,
      ].join("\r\n");

    const first = await app.inject({
      method: "PATCH",
      url: `/api/v1/business/${businessId}`,
      headers: {
        "content-type": "multipart/form-data; boundary=----first",
        ...testRequestHeaders("PATCH", auth, key),
      },
      payload: payloadFor("----first", [
        ["tradeName", "Reordered Venue"],
        ["phoneNumber", "1234567890"],
      ]),
    });
    expect(first.statusCode).toBe(200);
    expect(first.headers["idempotency-key"]).toBe(key);
    expect(dispatchEventMock).toHaveBeenCalledTimes(1);

    const retry = await app.inject({
      method: "PATCH",
      url: `/api/v1/business/${businessId}`,
      headers: {
        "content-type": "multipart/form-data; boundary=----second",
        ...testRequestHeaders("PATCH", auth, key),
      },
      payload: payloadFor("----second", [
        ["phoneNumber", "1234567890"],
        ["tradeName", "Reordered Venue"],
      ]),
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.headers["idempotency-key"]).toBe(key);
    expect(retry.body).toBe(first.body);
    expect(dispatchEventMock).toHaveBeenCalledTimes(1);
    const stored = await Business.findById(businessId).lean();
    expect(stored?.tradeName).toBe("Reordered Venue");
    expect(stored?.phoneNumber).toBe("1234567890");
  });

  it("keeps ownership as business owner over a lower membership", async () => {
    const { auth, businessId, userId } = await ownerAuthForBusiness();
    await createTestEmployeeMembership({
      businessId,
      userId,
      roles: ["Waiter"],
    });

    const response = await patchProfile(
      auth,
      businessId,
      "Owner Member Updated",
    );

    expect(response.statusCode).toBe(200);
    expect(dispatchedActorSource()).toBe("businessOwner");
  });

  it.each([
    ["effective manager layer", "Manager", "manager"],
    ["effective admin layer", "Admin", "manager"],
  ])("classifies a member with %s as %s", async (_label, role, expected) => {
    const business = await createTestBusiness({
      tradeName: `${role} Layer Venue`,
      currencyTrade: "USD",
      address: validAddress,
    });
    const auth = await membershipAuthForBusiness(business._id, [role]);

    const response = await patchField(
      auth,
      business._id.toString(),
      "acceptsDelivery",
      "true",
    );

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("application/json");
    expect(response.json()).toEqual({
      message: "Business updated successfully",
    });
    expect(dispatchedActorSource()).toBe(expected);
  });

  it.each([
    ["supervisor membership", "Supervisor"],
    ["employee membership", "Waiter"],
  ])("refuses %s before dispatching", async (_label, role) => {
    const business = await createTestBusiness({
      tradeName: `${role} Layer Venue`,
      currencyTrade: "USD",
      address: validAddress,
    });
    const auth = await membershipAuthForBusiness(business._id, [role]);

    const response = await patchField(
      auth,
      business._id.toString(),
      "acceptsDelivery",
      "true",
    );

    expect(response.statusCode).toBe(403);
    expect(response.headers["content-type"]).toContain(
      "application/problem+json",
    );
    expect(dispatchEventMock).not.toHaveBeenCalled();
  });
});
