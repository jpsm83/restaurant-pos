/**
 * POST /api/v1/auth/signup — confirmation email trigger
 */

import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  beforeAll,
  afterAll,
} from "vitest";

const sendEmailMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue({
    channel: "email",
    success: true,
    sentCount: 1,
  }),
);

vi.mock("../../src/communications/channels/emailChannel.ts", () => ({
  default: { send: sendEmailMock },
}));

import {
  emailRailFailure,
  emailRailSuccess,
  expectOneAccountSend,
} from "../helpers/accountEmailRail.ts";
import { getTestApp, resetTestApp } from "../setup.ts";
import {
  expectIdempotentReplay,
  expectLostReplyReplay,
  testRequestHeaders,
} from "../helpers/idempotency.ts";
import Business from "../../src/models/business.ts";
import { createTestBusiness } from "../helpers/fixtures.ts";
import RefreshSession from "../../src/models/refreshSession.ts";
import User from "../../src/models/user.ts";
import { createTestUser } from "../helpers/auth.ts";

async function waitForUserVerificationToken(
  email: string,
  opts?: { expectPresent: boolean },
): Promise<void> {
  const expectPresent = opts?.expectPresent ?? true;
  const maxAttempts = 280;
  for (let i = 0; i < maxAttempts; i++) {
    const row = await User.findOne({ "personalDetails.email": email })
      .select("verificationToken")
      .lean();
    const has = Boolean(row?.verificationToken);
    if (expectPresent ? has : !has) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(
    expectPresent
      ? "timeout waiting for verificationToken"
      : "timeout waiting for token to stay cleared",
  );
}

async function waitForSendMockCalls(count: number): Promise<void> {
  const maxAttempts = 280;
  for (let i = 0; i < maxAttempts; i++) {
    if (sendEmailMock.mock.calls.length >= count) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`timeout waiting for ${count} send mock call(s)`);
}

describe("POST /api/v1/auth/signup (confirmation email)", () => {
  beforeAll(async () => {
    await resetTestApp();
  });

  afterAll(async () => {
    await resetTestApp();
  });

  beforeEach(() => {
    sendEmailMock.mockReset();
    sendEmailMock.mockResolvedValue(emailRailSuccess);
  });

  it("returns 201 with session immediately and persists verification token after send", async () => {
    const app = await getTestApp();
    const email = `newuser-${Date.now()}@example.com`;

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: testRequestHeaders("POST"),
      payload: {
        email,
        password: "TestPassword123!",
        privacyAccepted: true,
        firstName: "Pat",
        lastName: "Lee",
      },
    });

    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.accessToken).toBeDefined();
    expect(body.user?.type).toBe("user");
    expect(body.user?.email).toBe(email);
    expect(body.user.sessionId).toBeUndefined();
    expect(body.refreshToken).toBeUndefined();
    expect(body.verificationEmailSent).toBe(true);

    const refreshCookie = res.cookies.find(
      (cookie) => cookie.name === "refresh_token",
    );
    expect(refreshCookie?.value).toBeTruthy();
    expect(res.body).not.toContain(refreshCookie!.value);
    const refreshRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: `refresh_token=${refreshCookie!.value}` },
    });
    expect(refreshRes.statusCode).toBe(200);
    expect(refreshRes.json().user.email).toBe(email);
    expect(refreshRes.json().user.sessionId).toBeUndefined();

    await waitForUserVerificationToken(email);
    const stored = await User.findOne({ "personalDetails.email": email })
      .select("verificationToken")
      .lean();
    expectOneAccountSend(sendEmailMock, {
      to: email,
      subject: "Confirm Your Email - POS",
      link: `/confirm-email?token=${stored?.verificationToken}`,
    });
  });

  it("requires a key and replays the same User and session on a same-key retry", async () => {
    const app = await getTestApp();
    const email = `retry-signup-${Date.now()}@example.com`;
    const payload = {
      email,
      password: "TestPassword123!",
      privacyAccepted: true,
      firstName: "Pat",
      lastName: "Lee",
    };
    const readState = async () => ({
      users: await User.countDocuments({ "personalDetails.email": email }),
      sessions: await RefreshSession.countDocuments(),
    });

    const { first, retry, stateAfterFirst, stateAfterReplay } =
      await expectIdempotentReplay({
        inject: (options) => app.inject(options),
        request: { method: "POST", url: "/api/v1/auth/signup", payload },
        key: `signup-retry-${Date.now()}`,
        expectedStatus: 201,
        differentPayload: { ...payload, firstName: "Other" },
        readState,
      });

    expect(stateAfterFirst).toEqual({ users: 1, sessions: 1 });
    expect(stateAfterReplay).toEqual(stateAfterFirst);
    expect(retry.json().user._id).toBe(first.json().user._id);
    expect(retry.json().accessToken).toBe(first.json().accessToken);
    const firstRefresh = first.cookies.find(
      (cookie) => cookie.name === "refresh_token",
    );
    const retryRefresh = retry.cookies.find(
      (cookie) => cookie.name === "refresh_token",
    );
    expect(firstRefresh?.value).toBeTruthy();
    expect(retryRefresh?.value).toBe(firstRefresh?.value);
    const refreshed = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: `refresh_token=${retryRefresh!.value}` },
    });
    expect(refreshed.statusCode, refreshed.body).toBe(200);
    expect(refreshed.json().user.id).toBe(first.json().user.id);
  });

  it("replays the same User, session, and refresh cookie after an internal server failure", async () => {
    const app = await getTestApp();
    const email = `lost-reply-signup-${Date.now()}@example.com`;
    const payload = {
      email,
      password: "TestPassword123!",
      privacyAccepted: true,
      firstName: "Pat",
      lastName: "Lee",
    };

    const { retry } = await expectLostReplyReplay({
      inject: (options) => app.inject(options),
      request: { method: "POST", url: "/api/v1/auth/signup", payload },
      key: `signup-lost-reply-${Date.now()}`,
      expectedStatus: 201,
      checkCommitted: async () => {
        await expect(
          User.countDocuments({ "personalDetails.email": email }),
        ).resolves.toBe(1);
        await expect(RefreshSession.countDocuments()).resolves.toBe(1);
      },
    });

    const retryRefresh = retry.cookies.find(
      (cookie) => cookie.name === "refresh_token",
    );
    expect(retryRefresh?.value).toBeTruthy();
    const refreshed = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: `refresh_token=${retryRefresh!.value}` },
    });
    expect(refreshed.statusCode, refreshed.body).toBe(200);
    expect(refreshed.json().user.id).toBe(retry.json().user.id);
  });

  it("creates only email, password, supplied names and language — no invented personal data", async () => {
    const app = await getTestApp();
    const email = `clean-signup-${Date.now()}@example.com`;

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: testRequestHeaders("POST"),
      payload: {
        email,
        password: "TestPassword123!",
        privacyAccepted: true,
        firstName: "Pat",
        languagePreference: "es",
      },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().user.languagePreference).toBe("es");
    expect(res.json().user.emailVerified).toBe(false);

    const stored = await User.findOne({ "personalDetails.email": email }).lean();
    expect(stored?.personalDetails.firstName).toBe("Pat");
    expect(stored?.personalDetails.lastName).toBeUndefined();
    expect(stored?.personalDetails.username).toBeUndefined();
    expect(stored?.personalDetails.phoneNumber).toBeUndefined();
    expect(stored?.personalDetails.address).toBeUndefined();
    expect(stored?.personalDetails.birthDate).toBeUndefined();
    expect(stored?.personalDetails.gender).toBeUndefined();
    expect(stored?.personalDetails.nationality).toBeUndefined();
    expect(stored?.personalDetails.idType).toBeUndefined();
    expect(stored?.personalDetails.idNumber).toBeUndefined();
    expect(stored?.languagePreference).toBe("es");
  });

  it("sends the sign-up verification in the chosen language", async () => {
    const app = await getTestApp();
    const email = `spanish-signup-${Date.now()}@example.com`;

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: testRequestHeaders("POST"),
      payload: {
        email,
        password: "TestPassword123!",
        privacyAccepted: true,
        firstName: "Pat",
        languagePreference: "es",
      },
    });

    expect(res.statusCode).toBe(201);
    await waitForUserVerificationToken(email);
    const stored = await User.findOne({ "personalDetails.email": email })
      .select("verificationToken")
      .lean();
    expectOneAccountSend(sendEmailMock, {
      to: email,
      subject: "Confirma tu correo electrónico - POS",
      link: `/confirm-email?token=${stored?.verificationToken}`,
    });
  });

  it("creates an account with email and password only", async () => {
    const app = await getTestApp();
    const email = `minimal-signup-${Date.now()}@example.com`;

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: testRequestHeaders("POST"),
      payload: {
        email,
        password: "TestPassword123!",
        privacyAccepted: true,
      },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().accessToken).toBeTruthy();
    const stored = await User.findOne({ "personalDetails.email": email }).lean();
    expect(stored?.personalDetails.email).toBe(email);
    expect(stored?.personalDetails.username).toBeUndefined();
    expect(stored?.personalDetails.firstName).toBeUndefined();
    expect(stored?.languagePreference).toBeUndefined();
  });

  it("stores privacy acceptance with a server timestamp and marketing consent off", async () => {
    const app = await getTestApp();
    const email = `acceptance-${Date.now()}@example.com`;
    const before = Date.now();

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: testRequestHeaders("POST"),
      payload: {
        email,
        password: "TestPassword123!",
        privacyAccepted: true,
      },
    });
    const after = Date.now();

    expect(res.statusCode).toBe(201);
    const stored = await User.findOne({ "personalDetails.email": email }).lean();
    expect(stored?.privacyAccepted).toBe(true);
    expect(stored?.privacyAcceptedAt).toBeInstanceOf(Date);
    expect(stored?.privacyAcceptedAt?.getTime()).toBeGreaterThanOrEqual(before);
    expect(stored?.privacyAcceptedAt?.getTime()).toBeLessThanOrEqual(after);
    expect(stored?.marketingConsent).toBe(false);
    expect(stored?.marketingConsentUpdatedAt).toBeUndefined();
  });

  it("rejects a signup without the acceptance proof before creating a user", async () => {
    const app = await getTestApp();
    const email = `no-acceptance-${Date.now()}@example.com`;

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: testRequestHeaders("POST"),
      payload: {
        email,
        password: "TestPassword123!",
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.json().errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "privacyAccepted" }),
      ]),
    );
    expect(await User.countDocuments({ "personalDetails.email": email })).toBe(
      0,
    );
  });

  it("rejects a signup that refuses the acceptance proof before creating a user", async () => {
    const app = await getTestApp();
    const email = `refused-acceptance-${Date.now()}@example.com`;

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: testRequestHeaders("POST"),
      payload: {
        email,
        password: "TestPassword123!",
        privacyAccepted: false,
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.json().errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "privacyAccepted" }),
      ]),
    );
    expect(await User.countDocuments({ "personalDetails.email": email })).toBe(
      0,
    );
  });

  it("returns a generic outcome and emails the owner for an active duplicate sign-up", async () => {
    const app = await getTestApp();
    const email = `active-duplicate-${Date.now()}@example.com`;
    sendEmailMock.mockClear();

    await User.create({
      personalDetails: {
        email,
        password: "hashedpassword",
        username: "existing-person",
      },
    });

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: testRequestHeaders("POST"),
      payload: {
        email,
        password: "TestPassword123!",
        privacyAccepted: true,
        firstName: "Someone",
        languagePreference: "es",
      },
    });

    expect(res.statusCode).toBe(202);
    expect(res.json().message).not.toContain("already exists");
    expect(res.json().accessToken).toBeUndefined();
    expect(
      res.cookies.find((cookie) => cookie.name === "refresh_token"),
    ).toBeUndefined();
    expect(await RefreshSession.countDocuments()).toBe(0);
    expect(await User.countDocuments({ "personalDetails.email": email })).toBe(1);
    const stored = await User.findOne({ "personalDetails.email": email }).lean();
    expect(stored?.languagePreference).toBeUndefined();

    await waitForSendMockCalls(1);
    const payload = sendEmailMock.mock.calls[0]?.[0] as {
      to?: unknown;
      subject?: unknown;
      text?: unknown;
    };
    expect(payload.to).toBe(email);
    expect(payload.subject).toBe("You Already Have a POS Account");
    expect(String(payload.text)).toContain("/login");
    expect(String(payload.text)).toContain("/forgot-password");
  });

  it("keeps the account and session, reports the failed send and allows a resend", async () => {
    const app = await getTestApp();
    const email = `rollback-${Date.now()}@example.com`;

    sendEmailMock.mockResolvedValue(emailRailFailure);

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: testRequestHeaders("POST"),
      payload: {
        email,
        password: "TestPassword123!",
        privacyAccepted: true,
      },
    });

    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.verificationEmailSent).toBe(false);
    expect(body.accessToken).toBeTruthy();
    expect(body.user?.email).toBe(email);

    const refreshCookie = res.cookies.find(
      (cookie) => cookie.name === "refresh_token",
    );
    expect(refreshCookie?.value).toBeTruthy();
    expect(await User.countDocuments({ "personalDetails.email": email })).toBe(
      1,
    );

    await waitForSendMockCalls(1);
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    await waitForUserVerificationToken(email, { expectPresent: false });

    sendEmailMock.mockResolvedValue(emailRailSuccess);
    const resend = await app.inject({
      method: "POST",
      url: "/api/v1/auth/resend-email-confirmation",
      headers: { authorization: `Bearer ${body.accessToken}` },
    });

    expect(resend.statusCode).toBe(200);
    await waitForUserVerificationToken(email);
    expect(sendEmailMock).toHaveBeenCalledTimes(2);
  });

  it("returns a reactivation gate response when signup email belongs to a soft-deleted user", async () => {
    const app = await getTestApp();
    const email = `reactivate-${Date.now()}@example.com`;

    await User.create({
      deleted: true,
      deletedAt: new Date(),
      languagePreference: "en",
      personalDetails: {
        username: "reactivate-user",
        email,
        password: "hashedpassword",
        firstName: "Re",
        lastName: "Activate",
        phoneNumber: "1234567890",
        birthDate: new Date("1990-01-01"),
        gender: "Other",
        nationality: "USA",
        idType: "Passport",
        idNumber: `ID-${Date.now()}`,
        address: {
          country: "USA",
          state: "CA",
          city: "LA",
          street: "Main St",
          buildingNumber: "123",
          postCode: "90001",
        },
        emailVerified: false,
      },
    });
    await User.updateOne(
      { "personalDetails.email": email },
      { $set: { languagePreference: "es" } },
    ).setOptions({ includeDeleted: true });

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: testRequestHeaders("POST"),
      payload: {
        email,
        password: "TestPassword123!",
        privacyAccepted: true,
        firstName: "Pat",
        lastName: "Lee",
      },
    });

    expect(res.statusCode).toBe(202);
    const body = JSON.parse(res.body);
    expect(body.reactivationRequired).toBe(true);
    expect(body.message).toContain("reactivation");
    expect(body.accessToken).toBeUndefined();
    expect(
      res.cookies.find((cookie) => cookie.name === "refresh_token"),
    ).toBeUndefined();
    expect(await RefreshSession.countDocuments()).toBe(0);

    const allRows = await User.find({ "personalDetails.email": email })
      .setOptions({ includeDeleted: true })
      .lean();
    expect(allRows).toHaveLength(1);
    expect(allRows[0].deleted).toBe(true);
    expect(allRows[0].verificationToken).toBeTruthy();
    expectOneAccountSend(sendEmailMock, {
      to: email,
      subject: "Confirma tu correo electrónico - POS",
      link: `/confirm-email?token=${allRows[0].verificationToken}`,
    });
  });

  it("reactivates the soft-deleted user when a business shares the signup email", async () => {
    const app = await getTestApp();
    const email = `shared-${Date.now()}@example.com`;

    await User.create({
      deleted: true,
      deletedAt: new Date(),
      personalDetails: {
        username: "shared-user",
        email,
        password: "hashedpassword",
        firstName: "Re",
        lastName: "Activate",
        phoneNumber: "1234567890",
        birthDate: new Date("1990-01-01"),
        gender: "Other",
        nationality: "USA",
        idType: "Passport",
        idNumber: `ID-SHARED-${Date.now()}`,
        address: {
          country: "USA",
          state: "CA",
          city: "LA",
          street: "Main St",
          buildingNumber: "123",
          postCode: "90001",
        },
        emailVerified: false,
      },
    });
    const business = await createTestBusiness({
      tradeName: "Shared Venue",
      legalName: "Shared Venue LLC",
      email,
      phoneNumber: "1234567890",
      taxNumber: `TAX-SHARED-${Date.now()}`,
      currencyTrade: "USD",
      address: {
        country: "USA",
        state: "CA",
        city: "LA",
        street: "Main St",
        buildingNumber: "123",
        postCode: "90001",
      },
    });

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: testRequestHeaders("POST"),
      payload: {
        email,
        password: "TestPassword123!",
        privacyAccepted: true,
        firstName: "Pat",
        lastName: "Lee",
      },
    });

    expect(res.statusCode).toBe(202);
    const user = await User.findOne({ "personalDetails.email": email })
      .setOptions({ includeDeleted: true })
      .lean();
    expect(user?.deleted).toBe(true);
    expect(user?.verificationToken).toBeTruthy();
    const venue = await Business.findById(business._id).lean();
    expect(venue?.email).toBe(email);
  });

  describe("refresh session replacement", () => {
    function refreshCookieFrom(response: {
      cookies: Array<{ name: string; value: string }>;
    }): string {
      const cookie = response.cookies.find(
        (candidate) => candidate.name === "refresh_token",
      );
      if (!cookie?.value) throw new Error("no refresh cookie on response");
      return cookie.value;
    }

    async function signInPresenter(label: string) {
      const app = await getTestApp();
      const presenter = await createTestUser({
        email: `${label}-presenter-${Date.now()}@test.com`,
      });
      const login = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email: presenter.email, password: presenter.password },
      });
      expect(login.statusCode).toBe(200);
      return {
        app,
        presenter,
        cookie: refreshCookieFrom(login),
        accessToken: login.json().accessToken as string,
      };
    }

    async function expectPresenterSessionAlive(
      app: Awaited<ReturnType<typeof getTestApp>>,
      cookie: string,
    ) {
      const refreshed = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${cookie}` },
      });
      expect(refreshed.statusCode).toBe(200);
    }

    it("replaces the presented session when sign-up issues a session", async () => {
      const { app, cookie, accessToken } = await signInPresenter(
        "signup-replace",
      );
      const email = `signup-replacement-${Date.now()}@example.com`;

      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        payload: {
          email,
          password: "TestPassword123!",
          privacyAccepted: true,
        },
        headers: {
          ...testRequestHeaders("POST"), cookie: `refresh_token=${cookie}`,
        },
      });

      expect(res.statusCode, res.body).toBe(201);
      const replacementCookie = refreshCookieFrom(res);
      expect(replacementCookie).not.toBe(cookie);

      const oldRefresh = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${cookie}` },
      });
      expect(oldRefresh.statusCode).toBe(401);

      const oldAccess = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(oldAccess.statusCode).toBe(401);

      const newRefresh = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: { cookie: `refresh_token=${replacementCookie}` },
      });
      expect(newRefresh.statusCode).toBe(200);
      expect(newRefresh.json().user.email).toBe(email);

      const newAccess = await app.inject({
        method: "GET",
        url: "/api/v1/auth/me",
        headers: {
          authorization: `Bearer ${newRefresh.json().accessToken as string}`,
        },
      });
      expect(newAccess.statusCode).toBe(200);
      expect(newAccess.json().user.email).toBe(email);
      await waitForSendMockCalls(1);
    });

    it("leaves the presented session untouched for a duplicate-account sign-up", async () => {
      const { app, cookie } = await signInPresenter("signup-duplicate");
      const email = `signup-duplicate-${Date.now()}@example.com`;
      await User.create({
        personalDetails: { email, password: "hashedpassword" },
      });

      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        payload: {
          email,
          password: "TestPassword123!",
          privacyAccepted: true,
        },
        headers: {
          ...testRequestHeaders("POST"), cookie: `refresh_token=${cookie}`,
        },
      });

      expect(res.statusCode).toBe(202);
      expect(res.json().accessToken).toBeUndefined();
      expect(
        res.cookies.find((candidate) => candidate.name === "refresh_token"),
      ).toBeUndefined();

      await expectPresenterSessionAlive(app, cookie);
      await waitForSendMockCalls(1);
    });

    it("leaves the presented session untouched for a reactivation-required sign-up", async () => {
      const { app, cookie } = await signInPresenter("signup-reactivation");
      const email = `signup-reactivation-${Date.now()}@example.com`;
      await User.create({
        deleted: true,
        deletedAt: new Date(),
        personalDetails: {
          email,
          password: "hashedpassword",
          firstName: "Re",
          lastName: "Activate",
        },
      });

      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        payload: {
          email,
          password: "TestPassword123!",
          privacyAccepted: true,
        },
        headers: {
          ...testRequestHeaders("POST"), cookie: `refresh_token=${cookie}`,
        },
      });

      expect(res.statusCode).toBe(202);
      expect(res.json().reactivationRequired).toBe(true);
      expect(
        res.cookies.find((candidate) => candidate.name === "refresh_token"),
      ).toBeUndefined();

      await expectPresenterSessionAlive(app, cookie);
      await waitForSendMockCalls(1);
    });
  });
});
