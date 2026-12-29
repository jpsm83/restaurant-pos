/**
 * POST /api/v1/auth/confirm-email-change
 *
 * Public: consume a pending sign-in email change token. On success the pending
 * address becomes the sign-in email (verified), the pending fields are cleared,
 * every refresh session is revoked, and a no-link notice goes to the old
 * address.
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
import crypto from "crypto";
import bcrypt from "bcrypt";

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

import { getTestApp, resetTestApp } from "../setup.ts";
import {
  expectIdempotentReplay,
  testRequestHeaders,
} from "../helpers/idempotency.ts";
import User from "../../src/models/user.ts";
import { CONFIRM_EMAIL_CONSUMPTION_ERROR_MESSAGE } from "../../src/auth/confirmEmail.ts";
import { CONFIRM_EMAIL_CHANGE_SUCCESS_MESSAGE } from "../../src/auth/confirmEmailChange.ts";

const testPassword = "TestPassword123!";
const oldEmail = "change-old@example.com";
const newEmail = "change-new@example.com";
const token = "c".repeat(64);

function randomToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

function futureExpiry(): Date {
  return new Date(Date.now() + 3_600_000);
}

async function createUser(
  email: string,
  overrides: Record<string, unknown> = {},
) {
  const hashedPassword = await bcrypt.hash(testPassword, 10);
  return User.create({
    personalDetails: {
      email,
      password: hashedPassword,
      username: `user-${email.replace(/[@.]/g, "-")}`,
      emailVerified: true,
    },
    ...overrides,
  });
}

function refreshCookieFrom(headers: Record<string, unknown>): string {
  const raw = headers["set-cookie"];
  const lines = Array.isArray(raw) ? raw : raw != null ? [String(raw)] : [];
  const prefix = "refresh_token=";
  for (const line of lines) {
    if (line.startsWith(prefix)) {
      const after = line.slice(prefix.length);
      const semi = after.indexOf(";");
      return semi >= 0 ? after.slice(0, semi) : after;
    }
  }
  throw new Error("refresh cookie not set");
}

describe("POST /api/v1/auth/confirm-email-change", () => {
  beforeAll(async () => {
    await resetTestApp();
  });

  afterAll(async () => {
    await resetTestApp();
  });

  beforeEach(() => {
    sendEmailMock.mockReset();
    sendEmailMock.mockResolvedValue({
      channel: "email",
      success: true,
      sentCount: 1,
    });
  });

  it("promotes the pending address, verifies it, clears the pending fields, and notifies the old address", async () => {
    const app = await getTestApp();
    const user = await createUser(oldEmail, {
      personalDetails: {
        email: oldEmail,
        username: "change-user",
        emailVerified: false,
      },
      pendingEmail: newEmail,
      pendingEmailToken: token,
      pendingEmailExpires: futureExpiry(),
      pendingEmailRequestedAt: new Date(),
      refreshSessionVersion: 0,
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email-change",
      headers: testRequestHeaders("POST"),
      payload: { token },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).message).toBe(
      CONFIRM_EMAIL_CHANGE_SUCCESS_MESSAGE,
    );

    const stored = await User.findById(user._id).lean();
    expect(stored?.personalDetails.email).toBe(newEmail);
    expect(stored?.personalDetails.emailVerified).toBe(true);
    expect(stored?.pendingEmail).toBeUndefined();
    expect(stored?.pendingEmailToken).toBeUndefined();
    expect(stored?.pendingEmailExpires).toBeUndefined();
    expect(stored?.pendingEmailRequestedAt).toBeUndefined();
    expect(stored?.refreshSessionVersion).toBe(1);

    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    const notice = sendEmailMock.mock.calls[0][0] as {
      to: string;
      subject: string;
      html: string;
      text: string;
    };
    expect(notice.to).toBe(oldEmail);
    expect(notice.subject).toContain("Sign-In Email Was Changed");
    expect(notice.html).toContain(newEmail);
    expect(notice.html).not.toContain("href=");
    expect(notice.text).not.toContain("http");
  });

  it("sends the old-address notice in the User's stored Spanish preference", async () => {
    const app = await getTestApp();
    const user = await createUser(oldEmail, {
      languagePreference: "en",
      pendingEmail: newEmail,
      pendingEmailToken: token,
      pendingEmailExpires: futureExpiry(),
      pendingEmailRequestedAt: new Date(),
    });
    // Set the preference after the pending change exists, so the notice can only
    // pick it up from the User record read at confirmation time.
    await User.updateOne(
      { _id: user._id },
      { $set: { languagePreference: "es" } },
    );

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email-change",
      headers: testRequestHeaders("POST"),
      payload: { token },
    });

    expect(response.statusCode).toBe(200);
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    const notice = sendEmailMock.mock.calls[0][0] as {
      to: string;
      subject: string;
      html: string;
      text: string;
    };
    expect(notice.to).toBe(oldEmail);
    expect(notice.subject).toBe("Se cambió tu correo de acceso de POS");
    expect(notice.html).toContain("Hola");
    expect(notice.html).toContain(newEmail);
    expect(notice.html).toContain("Nuevo correo de acceso");
    expect(notice.html).toContain(
      "alguien podría haber tomado el control de tu cuenta",
    );
    expect(notice.html).not.toContain("href=");
    expect(notice.text).toContain("Se cambió el correo de acceso");
    expect(notice.text).toContain(newEmail);
    expect(notice.text).toContain(
      "alguien podría haber tomado el control de tu cuenta",
    );
    expect(notice.text).not.toContain("http");
  });

  it.each([
    {
      label: "an English preference",
      storedPreference: "en",
      overrideTo: undefined,
    },
    {
      label: "no stored preference",
      storedPreference: undefined,
      overrideTo: undefined,
    },
    {
      label: "an unsupported stored preference",
      storedPreference: "en",
      overrideTo: "fr",
    },
    {
      label: "an unknown stored preference",
      storedPreference: "en",
      overrideTo: null,
    },
  ])(
    "sends the old-address notice in English for $label",
    async ({ storedPreference, overrideTo }) => {
      const app = await getTestApp();
      const user = await createUser(
        oldEmail,
        storedPreference ? { languagePreference: storedPreference } : {},
      );
      if (overrideTo !== undefined) {
        await User.updateOne(
          { _id: user._id },
          { $set: { languagePreference: overrideTo } },
        );
      }
      await User.updateOne(
        { _id: user._id },
        {
          $set: {
            pendingEmail: newEmail,
            pendingEmailToken: token,
            pendingEmailExpires: futureExpiry(),
            pendingEmailRequestedAt: new Date(),
          },
        },
      );

      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/confirm-email-change",
        headers: testRequestHeaders("POST"),
        payload: { token },
      });

      expect(response.statusCode).toBe(200);
      expect(sendEmailMock).toHaveBeenCalledTimes(1);
      const notice = sendEmailMock.mock.calls[0][0] as {
        to: string;
        subject: string;
        html: string;
        text: string;
      };
      expect(notice.to).toBe(oldEmail);
      expect(notice.subject).toBe("Your POS Sign-In Email Was Changed");
      expect(notice.html).toContain("New sign-in email");
      expect(notice.html).toContain(newEmail);
      expect(notice.html).toContain(
        "someone may have taken over your account",
      );
      expect(notice.html).not.toContain("href=");
      expect(notice.text).toContain("The sign-in email for your POS account");
      expect(notice.text).toContain(
        "someone may have taken over your account",
      );
      expect(notice.text).not.toContain("http");
    },
  );

  it("accepts an uppercase token", async () => {
    const app = await getTestApp();
    const user = await createUser(oldEmail, {
      pendingEmail: newEmail,
      pendingEmailToken: token,
      pendingEmailExpires: futureExpiry(),
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email-change",
      headers: testRequestHeaders("POST"),
      payload: { token: token.toUpperCase() },
    });

    expect(response.statusCode).toBe(200);
    const stored = await User.findById(user._id).lean();
    expect(stored?.personalDetails.email).toBe(newEmail);
  });

  it("returns the single non-revealing outcome for an unknown token", async () => {
    const app = await getTestApp();
    const user = await createUser(oldEmail, {
      pendingEmail: newEmail,
      pendingEmailToken: token,
      pendingEmailExpires: futureExpiry(),
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email-change",
      headers: testRequestHeaders("POST"),
      payload: { token: randomToken() },
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).detail).toBe(
      CONFIRM_EMAIL_CONSUMPTION_ERROR_MESSAGE,
    );
    expect(sendEmailMock).not.toHaveBeenCalled();

    const stored = await User.findById(user._id).lean();
    expect(stored?.personalDetails.email).toBe(oldEmail);
    expect(stored?.pendingEmailToken).toBe(token);
  });

  it("returns the same outcome for an expired token and leaves the account unchanged", async () => {
    const app = await getTestApp();
    const user = await createUser(oldEmail, {
      pendingEmail: newEmail,
      pendingEmailToken: token,
      pendingEmailExpires: new Date(Date.now() - 60_000),
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email-change",
      headers: testRequestHeaders("POST"),
      payload: { token },
    });

    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).detail).toBe(
      CONFIRM_EMAIL_CONSUMPTION_ERROR_MESSAGE,
    );
    expect(sendEmailMock).not.toHaveBeenCalled();

    const stored = await User.findById(user._id).lean();
    expect(stored?.personalDetails.email).toBe(oldEmail);
    expect(stored?.pendingEmail).toBe(newEmail);
    expect(stored?.pendingEmailToken).toBe(token);
  });

  it("requires a key and replays the first change on same-key retry", async () => {
    const app = await getTestApp();
    const user = await createUser(oldEmail, {
      pendingEmail: newEmail,
      pendingEmailToken: token,
      pendingEmailExpires: futureExpiry(),
    });
    const readState = async () => {
      const stored = await User.findById(user._id).lean();
      return {
        email: stored?.personalDetails.email,
        pendingEmail: stored?.pendingEmail ?? null,
        pendingToken: stored?.pendingEmailToken ?? null,
        notices: sendEmailMock.mock.calls.length,
      };
    };

    const { first, retry } = await expectIdempotentReplay({
      inject: (options) => app.inject(options),
      request: {
        method: "POST",
        url: "/api/v1/auth/confirm-email-change",
        payload: { token },
      },
      key: "confirm-email-change-retry",
      expectedStatus: 200,
      differentPayload: { token: randomToken() },
      readState,
    });

    expect(first.json().message).toBe(CONFIRM_EMAIL_CHANGE_SUCCESS_MESSAGE);
    expect(retry.body).toBe(first.body);
    const stored = await User.findById(user._id).lean();
    expect(stored?.personalDetails.email).toBe(newEmail);
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });

  it("returns the generic 400 when a new attempt consumes a spent link", async () => {
    const app = await getTestApp();
    const user = await createUser(oldEmail, {
      pendingEmail: newEmail,
      pendingEmailToken: token,
      pendingEmailExpires: futureExpiry(),
    });

    const first = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email-change",
      headers: testRequestHeaders("POST"),
      payload: { token },
    });
    expect(first.statusCode).toBe(200);

    const second = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email-change",
      headers: testRequestHeaders("POST"),
      payload: { token },
    });
    expect(second.statusCode).toBe(400);
    expect(JSON.parse(second.body).detail).toBe(
      CONFIRM_EMAIL_CONSUMPTION_ERROR_MESSAGE,
    );

    const stored = await User.findById(user._id).lean();
    expect(stored?.personalDetails.email).toBe(newEmail);
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
  });

  it("returns a conflict and clears the pending link when the new address became active elsewhere", async () => {
    const app = await getTestApp();
    const user = await createUser(oldEmail, {
      pendingEmail: newEmail,
      pendingEmailToken: token,
      pendingEmailExpires: futureExpiry(),
    });
    await createUser(newEmail);

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email-change",
      headers: testRequestHeaders("POST"),
      payload: { token },
    });

    expect(response.statusCode).toBe(409);
    expect(JSON.parse(response.body).detail).toBe(
      "That email is already used by another account.",
    );
    expect(sendEmailMock).not.toHaveBeenCalled();

    const stored = await User.findById(user._id).lean();
    expect(stored?.personalDetails.email).toBe(oldEmail);
    expect(stored?.pendingEmail).toBeUndefined();
    expect(stored?.pendingEmailToken).toBeUndefined();
  });

  it("returns a validation error when the token is missing or blank", async () => {
    const app = await getTestApp();

    const missing = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email-change",
      headers: testRequestHeaders("POST"),
      payload: {},
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.headers["content-type"]).toContain(
      "application/problem+json",
    );

    const blank = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email-change",
      headers: testRequestHeaders("POST"),
      payload: { token: "   " },
    });
    expect(blank.statusCode).toBe(400);
  });

  it("revokes sessions from before the change and accepts a new sign-in with the new address", async () => {
    const app = await getTestApp();
    const user = await createUser(oldEmail);

    const loginOld = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email: oldEmail, password: testPassword },
    });
    expect(loginOld.statusCode).toBe(200);
    const oldRefresh = refreshCookieFrom(
      loginOld.headers as Record<string, unknown>,
    );

    const refreshBefore = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: `refresh_token=${oldRefresh}` },
    });
    expect(refreshBefore.statusCode).toBe(200);

    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          pendingEmail: newEmail,
          pendingEmailToken: token,
          pendingEmailExpires: futureExpiry(),
        },
      },
    );

    const confirm = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email-change",
      headers: testRequestHeaders("POST"),
      payload: { token },
    });
    expect(confirm.statusCode).toBe(200);

    const refreshAfter = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: `refresh_token=${oldRefresh}` },
    });
    expect(refreshAfter.statusCode).toBe(401);

    const loginNew = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { email: newEmail, password: testPassword },
    });
    expect(loginNew.statusCode).toBe(200);
    const newRefresh = refreshCookieFrom(
      loginNew.headers as Record<string, unknown>,
    );

    const refreshNew = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { cookie: `refresh_token=${newRefresh}` },
    });
    expect(refreshNew.statusCode).toBe(200);
  });

  it("keeps the change when the notice cannot be sent", async () => {
    const app = await getTestApp();
    sendEmailMock.mockResolvedValue({
      channel: "email",
      success: false,
      sentCount: 0,
      error: "SMTP unavailable",
    });
    const user = await createUser(oldEmail, {
      pendingEmail: newEmail,
      pendingEmailToken: token,
      pendingEmailExpires: futureExpiry(),
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/confirm-email-change",
      headers: testRequestHeaders("POST"),
      payload: { token },
    });

    expect(response.statusCode).toBe(200);
    const stored = await User.findById(user._id).lean();
    expect(stored?.personalDetails.email).toBe(newEmail);
    expect(stored?.personalDetails.emailVerified).toBe(true);
  });
});
