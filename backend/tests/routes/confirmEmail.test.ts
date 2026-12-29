/**
 * POST /api/v1/auth/confirm-email
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import crypto from "crypto";
import bcrypt from "bcrypt";
import { getTestApp, resetTestApp } from "../setup.ts";
import {
  expectIdempotentReplay,
  testRequestHeaders,
} from "../helpers/idempotency.ts";
import User from "../../src/models/user.ts";
import Business from "../../src/models/business.ts";
import RefreshSession from "../../src/models/refreshSession.ts";
import { createTestBusiness } from "../helpers/fixtures.ts";
import {
  CONFIRM_EMAIL_CONSUMPTION_ERROR_MESSAGE,
  CONFIRM_EMAIL_MISSING_TOKEN_MESSAGE,
  CONFIRM_EMAIL_SUCCESS_MESSAGE,
} from "../../src/auth/confirmEmail.ts";
import { VERIFICATION_TOKEN_TTL_MS } from "../../src/auth/authEmailTokenFlow.ts";

const testPassword = "TestPassword123!";

function randomToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

function futureVerificationExpiry(): Date {
  return new Date(Date.now() + VERIFICATION_TOKEN_TTL_MS);
}

async function createTestUser(email: string) {
  const hashedPassword = await bcrypt.hash(testPassword, 10);
  return User.create({
    personalDetails: {
      email,
      password: hashedPassword,
      firstName: "Test",
      lastName: "User",
      phoneNumber: "1234567890",
      birthDate: new Date("1990-01-01"),
      gender: "Man",
      nationality: "USA",
      address: {
        country: "USA",
        state: "CA",
        city: "LA",
        street: "Main St",
        buildingNumber: "123",
        postCode: "90001",
      },
      idNumber: `ID-${email}`,
      idType: "Passport",
      username: "testuser",
    },
  });
}

describe("POST /api/v1/auth/confirm-email", () => {
  beforeAll(async () => {
    await resetTestApp();
  });

  afterAll(async () => {
    await resetTestApp();
  });

  it("returns 400 when token is missing or blank", async () => {
    const app = await getTestApp();

    const empty = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email",
      headers: testRequestHeaders("POST"),
      payload: { token: "" },
    });
    expect(empty.statusCode).toBe(400);
    expect(empty.headers["content-type"]).toContain("application/problem+json");
    const emptyBody = JSON.parse(empty.body);
    expect(emptyBody.errors[0].path).toBe("token");
    expect(emptyBody.errors[0].message).toBe(
      CONFIRM_EMAIL_MISSING_TOKEN_MESSAGE,
    );

    const missing = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email",
      headers: testRequestHeaders("POST"),
      payload: {},
    });
    expect(missing.statusCode).toBe(400);
  });

  it("verifies user email and clears verificationToken", async () => {
    const app = await getTestApp();
    const user = await createTestUser("confirm-user@example.com");
    const raw = randomToken();
    await User.updateOne({ _id: user._id }, { $set: { verificationToken: raw, verificationTokenExpires: futureVerificationExpiry() } });

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email",
      headers: testRequestHeaders("POST"),
      payload: { token: raw },
    });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.message).toBe(CONFIRM_EMAIL_SUCCESS_MESSAGE);

    const updated = await User.findById(user._id)
      .select("personalDetails.emailVerified verificationToken")
      .lean();
    expect(updated?.personalDetails?.emailVerified).toBe(true);
    expect(updated?.verificationToken).toBeFalsy();
  });

  it("accepts uppercase hex token matching stored verificationToken", async () => {
    const app = await getTestApp();
    const user = await createTestUser("confirm-upper@example.com");
    const raw = randomToken();
    await User.updateOne({ _id: user._id }, { $set: { verificationToken: raw, verificationTokenExpires: futureVerificationExpiry() } });

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email",
      headers: testRequestHeaders("POST"),
      payload: { token: raw.toUpperCase() },
    });

    expect(response.statusCode).toBe(200);
    const updated = await User.findById(user._id)
      .select("personalDetails.emailVerified verificationToken")
      .lean();
    expect(updated?.personalDetails?.emailVerified).toBe(true);
    expect(updated?.verificationToken).toBeFalsy();
  });

  it("returns 400 for an expired verification link without changing the account", async () => {
    const app = await getTestApp();
    const user = await createTestUser("expired-confirm@example.com");
    const raw = randomToken();
    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          verificationToken: raw,
          verificationTokenExpires: new Date(Date.now() - 60_000),
        },
      },
    );

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email",
      headers: testRequestHeaders("POST"),
      payload: { token: raw },
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).detail).toBe(
      CONFIRM_EMAIL_CONSUMPTION_ERROR_MESSAGE,
    );

    const unchanged = await User.findById(user._id)
      .select("personalDetails.emailVerified verificationToken")
      .lean();
    expect(unchanged?.personalDetails?.emailVerified).toBe(false);
    expect(unchanged?.verificationToken).toBe(raw);
  });

  it("returns 400 for wrong token", async () => {
    const app = await getTestApp();
    await createTestUser("wrong@example.com");

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email",
      headers: testRequestHeaders("POST"),
      payload: { token: randomToken() },
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).detail).toBe(
      CONFIRM_EMAIL_CONSUMPTION_ERROR_MESSAGE,
    );
  });

  it("requires a key and replays the first confirmation on same-key retry", async () => {
    const app = await getTestApp();
    const user = await createTestUser("replay@example.com");
    const raw = randomToken();
    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          verificationToken: raw,
          verificationTokenExpires: futureVerificationExpiry(),
        },
      },
    );
    const readState = async () => {
      const stored = await User.findById(user._id)
        .select("personalDetails.emailVerified verificationToken")
        .lean();
      return {
        verified: stored?.personalDetails?.emailVerified === true,
        token: stored?.verificationToken ?? null,
      };
    };

    const { first, retry } = await expectIdempotentReplay({
      inject: (options) => app.inject(options),
      request: {
        method: "POST",
        url: "/api/v1/auth/confirm-email",
        payload: { token: raw },
      },
      key: "confirm-email-retry",
      expectedStatus: 200,
      differentPayload: { token: randomToken() },
      readState,
    });

    expect(first.json().message).toBe(CONFIRM_EMAIL_SUCCESS_MESSAGE);
    expect(retry.body).toBe(first.body);
    expect(await readState()).toEqual({ verified: true, token: null });
  });

  it("reads a new attempt on a spent token as already done", async () => {
    const app = await getTestApp();
    const user = await createTestUser("spent@example.com");
    const raw = randomToken();
    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          verificationToken: raw,
          verificationTokenExpires: futureVerificationExpiry(),
        },
      },
    );

    const first = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email",
      headers: testRequestHeaders("POST"),
      payload: { token: raw },
    });
    expect(first.statusCode).toBe(200);

    const second = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email",
      headers: testRequestHeaders("POST"),
      payload: { token: raw },
    });
    expect(second.statusCode, second.body).toBe(200);
    expect(second.json().message).toBe(CONFIRM_EMAIL_SUCCESS_MESSAGE);

    const stored = await User.findById(user._id)
      .select("personalDetails.emailVerified verificationToken")
      .lean();
    expect(stored?.personalDetails?.emailVerified).toBe(true);
    expect(stored?.verificationToken).toBeUndefined();
  });

  it("verifies a Business contact email token after trying User tokens and creates no User or session", async () => {
    const app = await getTestApp();
    const raw = randomToken();
    const business = await createTestBusiness({
      tradeName: "Confirm Venue",
      email: "confirm-venue@example.com",
      currencyTrade: "USD",
      address: {
        country: "USA",
        state: "CA",
        city: "LA",
        street: "Main St",
        buildingNumber: "1",
        postCode: "90001",
      },
      contactVerificationToken: raw,
      contactVerificationTokenExpires: futureVerificationExpiry(),
      contactVerificationRequestedAt: new Date(),
    });

    const usersBefore = await User.countDocuments();
    const sessionsBefore = await RefreshSession.countDocuments();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email",
      headers: testRequestHeaders("POST"),
      payload: { token: raw },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).message).toBe(
      CONFIRM_EMAIL_SUCCESS_MESSAGE,
    );

    const updated = await Business.findById(business._id)
      .select(
        "email emailVerified contactVerificationToken contactVerificationTokenExpires contactVerificationRequestedAt",
      )
      .lean();
    expect(updated?.email).toBe("confirm-venue@example.com");
    expect(updated?.emailVerified).toBe(true);
    expect(updated?.contactVerificationToken).toBeFalsy();
    expect(updated?.contactVerificationTokenExpires).toBeFalsy();
    expect(updated?.contactVerificationRequestedAt).toBeFalsy();

    await expect(User.countDocuments()).resolves.toBe(usersBefore);
    await expect(RefreshSession.countDocuments()).resolves.toBe(sessionsBefore);
  });

  it("returns the generic 400 for an expired Business contact token and changes nothing", async () => {
    const app = await getTestApp();
    const raw = randomToken();
    const business = await createTestBusiness({
      tradeName: "Expired Venue",
      email: "expired-venue@example.com",
      currencyTrade: "USD",
      contactVerificationToken: raw,
      contactVerificationTokenExpires: new Date(Date.now() - 60_000),
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email",
      headers: testRequestHeaders("POST"),
      payload: { token: raw },
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).detail).toBe(
      CONFIRM_EMAIL_CONSUMPTION_ERROR_MESSAGE,
    );

    const unchanged = await Business.findById(business._id)
      .select(
        "emailVerified contactVerificationToken contactVerificationTokenExpires",
      )
      .lean();
    expect(unchanged?.emailVerified).toBe(false);
    expect(unchanged?.contactVerificationToken).toBe(raw);
    expect(unchanged?.contactVerificationTokenExpires).toBeTruthy();
  });

  it("replays a Business contact confirmation on a same-key retry", async () => {
    const app = await getTestApp();
    const raw = randomToken();
    const key = "confirm-business-retry";
    await createTestBusiness({
      tradeName: "Replay Venue",
      email: "replay-venue@example.com",
      currencyTrade: "USD",
      contactVerificationToken: raw,
      contactVerificationTokenExpires: futureVerificationExpiry(),
    });

    const first = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email",
      headers: testRequestHeaders("POST", { idempotencyKey: key }),
      payload: { token: raw },
    });
    expect(first.statusCode).toBe(200);

    const second = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email",
      headers: testRequestHeaders("POST", { idempotencyKey: key }),
      payload: { token: raw },
    });
    expect(second.statusCode).toBe(200);
    expect(second.body).toBe(first.body);
    expect(second.headers["idempotency-key"]).toBe(key);
  });

  it("reads a spent Business contact token as already done on a new attempt", async () => {
    const app = await getTestApp();
    const raw = randomToken();
    const business = await createTestBusiness({
      tradeName: "Spent Venue",
      email: "spent-venue@example.com",
      currencyTrade: "USD",
      contactVerificationToken: raw,
      contactVerificationTokenExpires: futureVerificationExpiry(),
    });

    const first = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email",
      headers: testRequestHeaders("POST"),
      payload: { token: raw },
    });
    expect(first.statusCode).toBe(200);

    const second = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email",
      headers: testRequestHeaders("POST"),
      payload: { token: raw },
    });
    expect(second.statusCode, second.body).toBe(200);
    expect(second.json().message).toBe(CONFIRM_EMAIL_SUCCESS_MESSAGE);

    const stored = await Business.findById(business._id)
      .select("emailVerified contactVerificationToken")
      .lean();
    expect(stored?.emailVerified).toBe(true);
    expect(stored?.contactVerificationToken).toBeUndefined();
  });

  it("never reactivates a soft-deleted Business through a contact token", async () => {
    const app = await getTestApp();
    const raw = randomToken();
    const business = await createTestBusiness({
      tradeName: "Deleted Venue",
      email: "deleted-venue@example.com",
      currencyTrade: "USD",
      contactVerificationToken: raw,
      contactVerificationTokenExpires: futureVerificationExpiry(),
    });
    await Business.updateOne(
      { _id: business._id },
      { $set: { deleted: true, deletedAt: new Date() } },
    );

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email",
      headers: testRequestHeaders("POST"),
      payload: { token: raw },
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).detail).toBe(
      CONFIRM_EMAIL_CONSUMPTION_ERROR_MESSAGE,
    );

    const unchanged = await Business.findById(business._id)
      .setOptions({ includeDeleted: true })
      .select(
        "deleted emailVerified contactVerificationToken contactVerificationTokenExpires",
      )
      .lean();
    expect(unchanged?.deleted).toBe(true);
    expect(unchanged?.emailVerified).toBe(false);
    expect(unchanged?.contactVerificationToken).toBe(raw);
  });

  it("reactivates a soft-deleted user when consuming a valid token", async () => {
    const app = await getTestApp();
    const user = await createTestUser("reactivate-confirm@example.com");
    const raw = randomToken();

    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          verificationToken: raw,
          verificationTokenExpires: futureVerificationExpiry(),
          deleted: true,
          deletedAt: new Date(),
        },
      },
    );

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email",
      headers: testRequestHeaders("POST"),
      payload: { token: raw },
    });

    expect(response.statusCode).toBe(200);

    const updated = await User.findById(user._id)
      .select("deleted deletedAt personalDetails.emailVerified verificationToken")
      .lean();
    expect(updated?.deleted).toBe(false);
    expect(updated?.deletedAt).toBeFalsy();
    expect(updated?.personalDetails?.emailVerified).toBe(true);
    expect(updated?.verificationToken).toBeFalsy();
  });
});
