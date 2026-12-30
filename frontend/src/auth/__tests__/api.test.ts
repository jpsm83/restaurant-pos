/**
 * Phase 7.2 — `fetch` contract for `/api/v1/auth/*` email flows (paths, bodies, errors).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  changePassword,
  confirmEmail,
  confirmEmailChange,
  deleteUserPhoto,
  getAccessToken,
  getAuthConfig,
  getCurrentUser,
  googleAuth,
  login,
  logout,
  requestEmailChange,
  requestEmailConfirmation,
  requestPasswordReset,
  resetPassword,
  resendEmailConfirmation,
  setAccessToken,
  signup,
} from "../api";
import { installTestLiveConnection } from "@/test/installTestLiveConnection";

const publishAuthSignIn = vi.fn();
const publishAuthSignOut = vi.fn();

vi.mock("../sessionSync", () => ({
  publishAuthSignIn: () => publishAuthSignIn(),
  publishAuthSignOut: () => publishAuthSignOut(),
}));

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function expectFailure(
  result: unknown,
  failure: {
    code: string;
    status?: number;
    serverMessage?: string;
    fieldErrors?: unknown;
  },
) {
  expect(result).toMatchObject({
    ok: false,
    error: expect.objectContaining(failure),
  });
}

describe("auth api — email / password-reset endpoints", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    localStorage.clear();
    setAccessToken(null);
    publishAuthSignIn.mockReset();
    publishAuthSignOut.mockReset();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    // Keep the live-ticket exchange out of these HTTP-contract assertions.
    installTestLiveConnection({
      requestTicket: () => null,
      scheduleReconnect: () => undefined,
    });
  });

  afterEach(() => {
    setAccessToken(null);
    vi.unstubAllGlobals();
  });

  it("login maps a legacy 401 message to a sign-in machine failure", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ message: "Invalid email or password" }, 401),
    );

    const result = await login({
      email: "user@example.com",
      password: "wrong",
    });

    expectFailure(result, {
      code: "signIn.unauthorized",
      status: 401,
      serverMessage: "Invalid email or password",
    });
    expect(publishAuthSignIn).not.toHaveBeenCalled();
  });

  it("login publishes a sign-in signal only when a session is issued", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          accessToken: "login-access",
          user: { id: "u1", email: "user@example.com", type: "user" },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ message: "Accepted" }));

    await login({ email: "user@example.com", password: "secret" });
    expect(publishAuthSignIn).toHaveBeenCalledTimes(1);

    await login({ email: "user@example.com", password: "secret" });
    expect(publishAuthSignIn).toHaveBeenCalledTimes(1);
  });

  it("signup publishes a sign-in signal only when a session is issued", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          accessToken: "signup-access",
          user: { id: "u2", email: "new@example.com", type: "user" },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ message: "Confirm your email", reactivationRequired: true }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ message: "Check your email to continue" }),
      );

    await signup({
      email: "new@example.com",
      password: "secret",
      privacyAccepted: true,
    });
    expect(publishAuthSignIn).toHaveBeenCalledTimes(1);

    await signup({
      email: "new@example.com",
      password: "secret",
      privacyAccepted: true,
    });
    expect(publishAuthSignIn).toHaveBeenCalledTimes(1);

    await signup({
      email: "new@example.com",
      password: "secret",
      privacyAccepted: true,
    });
    expect(publishAuthSignIn).toHaveBeenCalledTimes(1);
  });

  it("signup surfaces whether the verification email was sent", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        accessToken: "signup-access",
        user: { id: "u2", email: "new@example.com", type: "user" },
        verificationEmailSent: false,
      }),
    );

    const result = await signup({
      email: "new@example.com",
      password: "secret",
      privacyAccepted: true,
    });

    expect(result).toMatchObject({
      ok: true,
      data: { verificationEmailSent: false },
    });
  });

  it("logout publishes sign-out after clearing local access", async () => {
    setAccessToken("old-access");
    let tokenAtPublish: string | null | undefined;
    publishAuthSignOut.mockImplementationOnce(() => {
      tokenAtPublish = getAccessToken();
    });
    fetchMock.mockResolvedValueOnce(jsonResponse({ message: "Logged out" }));

    await logout();

    expect(publishAuthSignOut).toHaveBeenCalledTimes(1);
    expect(tokenAtPublish).toBeNull();
    expect(getAccessToken()).toBeNull();
    expect(sessionStorage.getItem("restaurant_pos_auth_access")).toBeNull();
  });

  it("does not try to refresh an anonymous 401", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ message: "Unauthorized" }, 401),
    );

    const result = await getCurrentUser();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expectFailure(result, { code: "session.unauthorized", status: 401 });
  });

  it("refreshes once and retries when a prior session exists", async () => {
    localStorage.setItem("auth_had_session", "1");
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ message: "Unauthorized" }, 401))
      .mockResolvedValueOnce(jsonResponse({ accessToken: "new-jwt" }))
      .mockResolvedValueOnce(
        jsonResponse({
          user: { id: "u1", email: "user@example.com", type: "user" },
        }),
      );

    const result = await getCurrentUser();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result).toEqual({
      ok: true,
      data: { id: "u1", email: "user@example.com", type: "user" },
    });
  });

  it("googleAuth POSTs the Google credential, language, and acceptance proof", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        accessToken: "google-access",
        user: { id: "u1", email: "google@example.com", type: "user" },
      }),
    );

    const result = await googleAuth({
      credential: "google-id-token",
      intent: "signup",
      languagePreference: "es",
      privacyAccepted: true,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/v1\/auth\/google$/);
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("include");
    expect(init.body).toBe(
      JSON.stringify({
        credential: "google-id-token",
        intent: "signup",
        languagePreference: "es",
        privacyAccepted: true,
      }),
    );
    expect(result).toEqual({
      ok: true,
      data: {
        accessToken: "google-access",
        user: { id: "u1", email: "google@example.com", type: "user" },
        reactivationRequired: false,
      },
    });
    expect(publishAuthSignIn).toHaveBeenCalledTimes(1);
  });

  it("googleAuth marks a reactivation message as a machine outcome", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        message:
          "Account reactivation required. Please confirm the email link we sent to reactivate this account.",
      }),
    );

    const result = await googleAuth({ credential: "google-id-token", intent: "signin" });

    expect(result).toEqual({
      ok: true,
      data: {
        accessToken: undefined,
        user: null,
        reactivationRequired: true,
      },
    });
    expect(publishAuthSignIn).not.toHaveBeenCalled();
  });

  it("googleAuth publishes nothing when the credential is rejected", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          type: "https://restaurant-pos.app/errors/unauthorized",
          title: "Unauthorized",
          status: 401,
          detail: "Invalid Google credential",
          instance: "/api/v1/auth/google",
        },
        401,
      ),
    );

    const result = await googleAuth({ credential: "bad", intent: "signin" });

    expectFailure(result, {
      code: "googleAuth.unauthorized",
      status: 401,
      serverMessage: "Invalid Google credential",
    });
    expect(publishAuthSignIn).not.toHaveBeenCalled();
  });

  it("googleAuth maps an unknown sign-in account to the account-not-found outcome", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          type: "https://restaurant-pos.app/errors/account-not-found",
          title: "Not Found",
          status: 404,
          detail: "No account found for this Google sign-in.",
          instance: "/api/v1/auth/google",
        },
        404,
      ),
    );

    const result = await googleAuth({
      credential: "google-id-token",
      intent: "signin",
    });

    expectFailure(result, {
      code: "googleAuth.accountNotFound",
      status: 404,
      serverMessage: "No account found for this Google sign-in.",
    });
    expect(publishAuthSignIn).not.toHaveBeenCalled();
  });

  it("getAuthConfig GETs the unauthenticated config endpoint", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ googleSignInEnabled: true }),
    );

    await expect(getAuthConfig()).resolves.toEqual({
      googleSignInEnabled: true,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(urlPath(url)).toMatch(/\/api\/v1\/auth\/config$/);
    expect(init.method).toBe("GET");
    expect(init.credentials).toBe("include");
  });

  it("getAuthConfig throws a machine failure when the config request fails", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          type: "https://restaurant-pos.app/errors/internal",
          title: "Internal Server Error",
          status: 500,
        },
        500,
      ),
    );

    await expect(getAuthConfig()).rejects.toMatchObject({
      code: "authConfig.internal",
      status: 500,
    });
  });

  it("requestEmailConfirmation POSTs JSON email", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ message: "OK" }));

    const result = await requestEmailConfirmation("user@example.com");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/v1\/auth\/request-email-confirmation$/);
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("include");
    expect(init.body).toBe(JSON.stringify({ email: "user@example.com" }));
    expect(result).toEqual({ ok: true, data: { message: "OK" } });
  });

  it("requestEmailConfirmation reads the problem-details detail", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          type: "https://restaurant-pos.app/errors/conflict",
          title: "Conflict",
          status: 429,
          detail: "Too many requests",
          instance: "/api/v1/auth/request-email-confirmation",
        },
        429,
      ),
    );

    const result = await requestEmailConfirmation("user@example.com");

    expectFailure(result, {
      code: "resendConfirmation.conflict",
      status: 429,
      serverMessage: "Too many requests",
    });
  });

  it("requestEmailConfirmation falls back to errors[] when detail is absent", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          title: "Bad Request",
          status: 400,
          errors: [{ path: "email", message: "Invalid email" }],
        },
        400,
      ),
    );

    const result = await requestEmailConfirmation("user@example.com");

    expectFailure(result, {
      code: "resendConfirmation.validation",
      status: 400,
      serverMessage: "Invalid email",
      fieldErrors: [{ field: "email", message: "Invalid email" }],
    });
  });

  it("requestEmailConfirmation uses generic copy when body has no problem details", async () => {
    fetchMock.mockResolvedValueOnce(new Response("", { status: 500 }));

    const result = await requestEmailConfirmation("user@example.com");

    expectFailure(result, {
      code: "resendConfirmation.internal",
      status: 500,
    });
  });

  it("confirmEmail POSTs token", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ message: "Verified" }));

    const result = await confirmEmail("raw-token");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/v1\/auth\/confirm-email$/);
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({ token: "raw-token" }));
    expect(result).toEqual({ ok: true, data: { message: "Verified" } });
  });

  it("requestPasswordReset POSTs email", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ message: "Check inbox" }));

    const result = await requestPasswordReset("a@b.co");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/v1\/auth\/request-password-reset$/);
    expect(init.body).toBe(JSON.stringify({ email: "a@b.co" }));
    expect(result.ok).toBe(true);
  });

  it("requestPasswordReset returns error when fetch rejects (network)", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    const result = await requestPasswordReset("a@b.co");

    expectFailure(result, {
      code: "passwordReset.transport",
      serverMessage: "Failed to fetch",
    });
  });

  it("resetPassword POSTs token and newPassword", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ message: "Updated" }));

    const result = await resetPassword("tok", "NewPass1!");

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.body).toBe(
      JSON.stringify({ token: "tok", newPassword: "NewPass1!" }),
    );
    expect(urlPath(fetchMock.mock.calls[0][0] as string)).toMatch(
      /\/api\/v1\/auth\/reset-password$/,
    );
    expect(result.ok).toBe(true);
  });

  it("resendEmailConfirmation sends Bearer when access token is set", async () => {
    setAccessToken("jwt-here");
    fetchMock.mockResolvedValueOnce(jsonResponse({ message: "Sent" }));

    await resendEmailConfirmation();

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = new Headers(init.headers as HeadersInit);
    expect(headers.get("Authorization")).toBe("Bearer jwt-here");
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({}));
    expect(urlPath(fetchMock.mock.calls[0][0] as string)).toMatch(
      /\/api\/v1\/auth\/resend-email-confirmation$/,
    );
  });

  it("requestEmailChange POSTs the new address and current password with Bearer", async () => {
    setAccessToken("jwt-here");
    fetchMock.mockResolvedValueOnce(jsonResponse({ message: "Sent" }));

    const result = await requestEmailChange("new@example.com", {
      currentPassword: "Secret123!",
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = new Headers(init.headers as HeadersInit);
    expect(urlPath(url)).toMatch(/\/api\/v1\/auth\/request-email-change$/);
    expect(init.method).toBe("POST");
    expect(headers.get("Authorization")).toBe("Bearer jwt-here");
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(init.body).toBe(
      JSON.stringify({
        newEmail: "new@example.com",
        currentPassword: "Secret123!",
      }),
    );
    expect(result).toEqual({ ok: true, data: { message: "Sent" } });
  });

  it("requestEmailChange POSTs a Google credential for re-authentication", async () => {
    setAccessToken("jwt-here");
    fetchMock.mockResolvedValueOnce(jsonResponse({ message: "Sent" }));

    await requestEmailChange("new@example.com", {
      googleCredential: "google-id-token",
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.body).toBe(
      JSON.stringify({
        newEmail: "new@example.com",
        googleCredential: "google-id-token",
      }),
    );
  });

  it("confirmEmailChange POSTs the token without an Authorization header", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ message: "Updated" }));

    const result = await confirmEmailChange("abc123");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(urlPath(url)).toMatch(/\/api\/v1\/auth\/confirm-email-change$/);
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("include");
    expect(init.body).toBe(JSON.stringify({ token: "abc123" }));
    const headers = new Headers(init.headers as HeadersInit);
    expect(headers.get("Authorization")).toBeNull();
    expect(result).toEqual({ ok: true, data: { message: "Updated" } });
  });

  it("confirmEmailChange maps an invalid link to the machine outcome", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          title: "Bad Request",
          status: 400,
          detail:
            "This link is invalid or has expired. Please request a new one.",
        },
        400,
      ),
    );

    const result = await confirmEmailChange("stale");

    expectFailure(result, {
      code: "confirmEmailChange.badRequest",
      status: 400,
    });
  });

  it("requestEmailChange maps the cooldown to the rate-limited machine outcome", async () => {
    setAccessToken("jwt-here");
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          type: "https://restaurant-pos.app/errors/rate-limited",
          title: "Too Many Requests",
          status: 429,
          detail:
            "A confirmation link was already sent recently. Check your inbox to complete the change.",
        },
        429,
      ),
    );

    const result = await requestEmailChange("new@example.com", {
      currentPassword: "Secret123!",
    });

    expectFailure(result, {
      code: "emailChange.rateLimited",
      status: 429,
    });
  });

  it("requestEmailChange maps a wrong password to the machine outcome", async () => {
    setAccessToken("jwt-here");
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          type: "https://restaurant-pos.app/errors/unauthorized",
          title: "Unauthorized",
          status: 401,
          detail: "Current password is incorrect.",
        },
        401,
      ),
    );

    const result = await requestEmailChange("new@example.com", {
      currentPassword: "wrong",
    });

    expectFailure(result, {
      code: "emailChange.unauthorized",
      status: 401,
    });
  });

  it("sends one standard Idempotency-Key per intentional keyed fetch and reuses it on retry", async () => {
    const credentials = {
      email: "keyed-signup@example.com",
      password: "secret",
      privacyAccepted: true,
    };
    fetchMock
      .mockRejectedValueOnce(new TypeError("network down"))
      .mockResolvedValueOnce(jsonResponse({ message: "Check your email" }))
      .mockResolvedValueOnce(jsonResponse({ message: "Check your email" }));

    const failed = await signup(credentials);
    expectFailure(failed, { code: "signUp.transport" });

    const retried = await signup(credentials);
    expect(retried).toMatchObject({ ok: true });

    const corrected = await signup({
      ...credentials,
      email: "corrected-signup@example.com",
    });
    expect(corrected).toMatchObject({ ok: true });

    const header = (callIndex: number, name: string) =>
      new Headers(
        (fetchMock.mock.calls[callIndex] as [string, RequestInit])[1]
          .headers as HeadersInit,
      ).get(name);
    const firstKey = header(0, "Idempotency-Key");
    expect(firstKey).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(header(0, "X-Idempotency-Key")).toBeNull();
    expect(header(1, "Idempotency-Key")).toBe(firstKey);
    expect(header(2, "Idempotency-Key")).not.toBe(firstKey);
  });

  it("keys profile photo deletion while session auth calls stay unkeyed", async () => {
    setAccessToken("jwt-here");
    fetchMock
      .mockRejectedValueOnce(new TypeError("network down"))
      .mockResolvedValueOnce(jsonResponse({ message: "Deleted" }))
      .mockResolvedValueOnce(jsonResponse({ message: "Logged out" }));

    expectFailure(await deleteUserPhoto("u1"), {
      code: "profilePhotoDelete.transport",
    });
    expect(await deleteUserPhoto("u1")).toMatchObject({ ok: true });
    expect(await logout()).toMatchObject({ ok: true });

    const headerOf = (callIndex: number) =>
      new Headers(
        (fetchMock.mock.calls[callIndex] as [string, RequestInit])[1]
          .headers as HeadersInit,
      );
    const firstKey = headerOf(0).get("Idempotency-Key");
    expect(firstKey).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(headerOf(1).get("Idempotency-Key")).toBe(firstKey);
    expect(headerOf(2).get("Idempotency-Key")).toBeNull();
  });

  it.each([
    ["confirmEmail", () => confirmEmail("confirm-token")],
    ["resetPassword", () => resetPassword("reset-token", "NewPass1!")],
    ["confirmEmailChange", () => confirmEmailChange("change-token")],
    [
      "requestEmailChange",
      () =>
        requestEmailChange("ui-change@example.com", {
          currentPassword: "Secret123!",
        }),
    ],
    [
      "changePassword",
      () =>
        changePassword("NewPass1!", "NewPass1!", {
          currentPassword: "Secret123!",
        }),
    ],
  ])("%s sends a standard Idempotency-Key", async (_name, call) => {
    setAccessToken("jwt-here");
    fetchMock.mockResolvedValueOnce(jsonResponse({ message: "Accepted" }));

    expect(await call()).toMatchObject({ ok: true });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = new Headers(init.headers as HeadersInit);
    expect(headers.get("Idempotency-Key")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(headers.get("X-Idempotency-Key")).toBeNull();
  });
});

function urlPath(full: string): string {
  try {
    return new URL(full, "http://localhost").pathname;
  } catch {
    return full;
  }
}
