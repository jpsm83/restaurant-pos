/**
 * **Auth HTTP client** (`src/auth`) — **`fetch`**-based calls to **`/api/v1/auth/*`** (not Axios).
 *
 * ## Token model
 * - **In-memory** `accessToken` + **`sessionStorage`** (`restaurant_pos_auth_access`) for same-tab reloads.
 * - **Refresh** uses HttpOnly cookie via `credentials: "include"` on `POST /refresh`.
 * - **`getAccessToken` / `setAccessToken`** are imported by **`services/http.ts`** so Axios requests get the same Bearer as these `fetch` calls.
 *
 * ## Wiring
 * - **`AuthProvider`** (`store/AuthContext.tsx`) calls `loadPersistedAccessToken`, `getCurrentUser`, `refreshSession`, `setAccessToken` on bootstrap.
 * - **Pages** use `login`, `signup`, `logout`, `getCurrentUser`, and public email/password flows from **`@/auth/api`**.
 * - **`login` / `signup` / `googleAuth`** publish a cross-tab sign-in signal only when the response issued a session.
 * - **`logout`** clears the token, clears the TanStack query cache, then publishes a cross-tab sign-out signal.
 * - **`setAccessToken`** opens the live connection with the access session just received, and closes it when the token is cleared.
 *
 * **401 handling:** `authRequest` retries once after **`refreshSession`** when the client still holds a token or a prior-session hint (except when `retryOnUnauthorized` is false for login/signup/refresh/logout).
 */
import { useQuery } from "@tanstack/react-query";
import type { IAuthConfigResponse } from "restaurant-pos-packages/interfaces/IAuth";
import type {
  AuthLoginSnapshot,
  AuthSession,
  GoogleAuthCredentials,
  LoginCredentials,
  SignupCredentials,
  UserProfile,
} from "./types";
import { queryClient } from "@/services/queryClient";
import { queryKeys } from "@/services/queryKeys";
import {
  toServiceRequestError,
  toServiceRequestErrorFromResponse,
  toServiceTransportError,
  type ServiceOperation,
  type ServiceRequestError,
} from "@/services/serviceErrors";
import {
  attemptPayloadSignature,
  runKeyedAttempt,
} from "@/services/idempotencyKey";
import { syncLiveConnection } from "@/live/connection";
import { resolveApiBaseUrl } from "@/services/apiBaseUrl";
import { hasPriorSession } from "./sessionHint";
import { publishAuthSignIn, publishAuthSignOut } from "./sessionSync";

const ACCESS_TOKEN_STORAGE_KEY = "restaurant_pos_auth_access";

/**
 * Auth-fetch routes that require a shared attempt key (ADR-0020 §7/§9).
 * Session/recovery requests stay outside required key replay.
 */
const KEYED_AUTH_PATHS = new Set([
  "/api/v1/auth/signup",
  "/api/v1/auth/confirm-email",
  "/api/v1/auth/reset-password",
  "/api/v1/auth/confirm-email-change",
  "/api/v1/auth/request-email-change",
  "/api/v1/auth/change-password",
]);

const KEYED_USER_IMAGE_PATH = /^\/api\/v1\/users\/[^/]+\/image$/;

function isKeyedAuthRequest(method: string, path: string): boolean {
  if (method === "DELETE" && KEYED_USER_IMAGE_PATH.test(path)) return true;
  return method === "POST" && KEYED_AUTH_PATHS.has(path);
}

let accessToken: string | null = null;

/** Persists access JWT for same-tab reloads; refresh cookie remains the long-lived secret (httpOnly). */
export function setAccessToken(token: string | null) {
  accessToken = token;
  if (typeof window === "undefined") {
    syncLiveConnection(token);
    return;
  }
  try {
    if (token) sessionStorage.setItem(ACCESS_TOKEN_STORAGE_KEY, token);
    else sessionStorage.removeItem(ACCESS_TOKEN_STORAGE_KEY);
  } catch {
    // private mode / quota
  }
  syncLiveConnection(token);
}

/** Read token saved for this tab (before in-memory module state is set). */
export function loadPersistedAccessToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return sessionStorage.getItem(ACCESS_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Successful auth endpoints return `accessToken` + `user` session payload (same shape as `/auth/me`’s `user`). */
interface AuthTokenResponseBody {
  accessToken?: string;
  user?: AuthSession;
  message?: string;
  reactivationRequired?: boolean;
  /** Signup only: `false` when the account exists but the verification email failed. */
  verificationEmailSent?: boolean;
}

/** Many unauthenticated auth routes return `{ message }` (success, generic, or error copy). */
type AuthMessageResponseBody = { message?: string };

/** Apply a sign-in response and tell other tabs only when it issued a session. */
function applyIssuedSession(data: AuthTokenResponseBody | null): void {
  const token = data?.accessToken ?? null;
  setAccessToken(token);
  if (token) publishAuthSignIn();
}

async function parseJson<T>(response: Response): Promise<T | null> {
  try {
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

function getAuthHeaders(
  headers?: HeadersInit,
  hasBody = false,
  attemptHeaders?: Record<string, string>
): Headers {
  const nextHeaders = new Headers(headers);
  if (hasBody && !nextHeaders.has("Content-Type")) {
    nextHeaders.set("Content-Type", "application/json");
  }

  if (accessToken) {
    nextHeaders.set("Authorization", `Bearer ${accessToken}`);
  }

  for (const [name, value] of Object.entries(attemptHeaders ?? {})) {
    nextHeaders.set(name, value);
  }

  return nextHeaders;
}

/** Let the runtime set the multipart boundary instead of forcing JSON. */
function hasJsonBody(body: BodyInit | null | undefined): boolean {
  return (
    body !== undefined &&
    body !== null &&
    !(typeof FormData !== "undefined" && body instanceof FormData)
  );
}

async function executeAuthRequest<T>(
  operation: ServiceOperation,
  path: string,
  options?: RequestInit,
  retryOnUnauthorized = true,
  attemptHeaders?: Record<string, string>
): Promise<
  { ok: true; data: T | null } | { ok: false; error: ServiceRequestError }
> {
  const response = await fetch(`${resolveApiBaseUrl()}${path}`, {
    ...options,
    credentials: "include",
    headers: getAuthHeaders(
      options?.headers,
      hasJsonBody(options?.body),
      attemptHeaders
    ),
  });

  const payload = await parseJson<{ message?: string } & T>(response);

  if (
    response.status === 401 &&
    retryOnUnauthorized &&
    (accessToken !== null || hasPriorSession())
  ) {
    const refreshed = await refreshSession();

    if (refreshed.ok) {
      return executeAuthRequest<T>(
        operation,
        path,
        options,
        false,
        attemptHeaders
      );
    }
  }

  if (!response.ok) {
    return {
      ok: false,
      error: toServiceRequestErrorFromResponse(
        operation,
        response.status,
        payload
      ),
    };
  }

  return { ok: true, data: payload };
}

async function authRequest<T>(
  operation: ServiceOperation,
  path: string,
  options?: RequestInit,
  retryOnUnauthorized = true
): Promise<
  { ok: true; data: T | null } | { ok: false; error: ServiceRequestError }
> {
  const method = (options?.method ?? "GET").toUpperCase();
  if (!isKeyedAuthRequest(method, path)) {
    try {
      return await executeAuthRequest<T>(
        operation,
        path,
        options,
        retryOnUnauthorized
      );
    } catch (e) {
      return { ok: false, error: toServiceTransportError(operation, e) };
    }
  }

  const signature = `auth:${operation}:${method}:${path}:${attemptPayloadSignature(
    options?.body ?? null
  )}`;
  try {
    return await runKeyedAttempt(signature, operation, async (headers) => {
      const result = await executeAuthRequest<T>(
        operation,
        path,
        options,
        retryOnUnauthorized,
        headers
      );
      if (!result.ok) throw result.error;
      return result;
    });
  } catch (e) {
    return { ok: false, error: toServiceRequestError(e, operation) };
  }
}

export async function login(credentials: LoginCredentials) {
  const result = await authRequest<AuthTokenResponseBody>(
    "signIn",
    "/api/v1/auth/login",
    {
      method: "POST",
      body: JSON.stringify(credentials),
    },
    false
  );

  if (result.ok) {
    applyIssuedSession(result.data ?? null);
    return {
      ok: true as const,
      data: {
        accessToken: result.data?.accessToken,
        user: result.data?.user ?? null,
      } satisfies AuthLoginSnapshot,
    };
  }

  return result;
}

/**
 * `GET /api/v1/auth/config` — server-side auth availability for public
 * surfaces. A failure is thrown as a machine failure; callers treat it as
 * "feature unavailable" rather than blocking email/password.
 */
export async function getAuthConfig(
  signal?: AbortSignal,
): Promise<IAuthConfigResponse> {
  const result = await authRequest<IAuthConfigResponse>(
    "authConfig",
    "/api/v1/auth/config",
    {
      method: "GET",
      ...(signal ? { signal } : {}),
    },
    false,
  );

  if (!result.ok) throw result.error;

  return {
    googleSignInEnabled: result.data?.googleSignInEnabled === true,
  };
}

/**
 * Cached auth-surface availability. No retries: a failed config request keeps
 * the Google entry hidden and email/password usable.
 */
export function useAuthConfigQuery() {
  return useQuery({
    queryKey: queryKeys.auth.config(),
    queryFn: ({ signal }) => getAuthConfig(signal),
    retry: false,
  });
}

/** One Google entry path shared by the sign-in and sign-up forms. */
export async function googleAuth(credentials: GoogleAuthCredentials) {
  const result = await authRequest<AuthTokenResponseBody>(
    "googleAuth",
    "/api/v1/auth/google",
    {
      method: "POST",
      body: JSON.stringify(credentials),
    },
    false
  );

  if (result.ok) {
    applyIssuedSession(result.data ?? null);
    return {
      ok: true as const,
      data: {
        accessToken: result.data?.accessToken,
        user: result.data?.user ?? null,
        reactivationRequired: Boolean(
          !result.data?.user && result.data?.message,
        ),
      } satisfies AuthLoginSnapshot,
    };
  }

  return result;
}

export async function signup(credentials: SignupCredentials) {
  const result = await authRequest<AuthTokenResponseBody>(
    "signUp",
    "/api/v1/auth/signup",
    {
      method: "POST",
      body: JSON.stringify(credentials),
    },
    false
  );

  if (result.ok) {
    applyIssuedSession(result.data ?? null);
    return {
      ok: true as const,
      data: {
        accessToken: result.data?.accessToken,
        user: result.data?.user ?? null,
        reactivationRequired: result.data?.reactivationRequired === true,
        verificationEmailSent: result.data?.verificationEmailSent,
      } satisfies AuthLoginSnapshot,
    };
  }

  return result;
}

export async function refreshSession() {
  const result = await authRequest<AuthTokenResponseBody>(
    "session",
    "/api/v1/auth/refresh",
    {
      method: "POST",
    },
    false
  );

  if (result.ok) {
    setAccessToken(result.data?.accessToken ?? null);
    return {
      ok: true as const,
      data: {
        accessToken: result.data?.accessToken,
        user: result.data?.user ?? null,
      } satisfies AuthLoginSnapshot,
    };
  }

  setAccessToken(null);
  return result;
}

export async function getCurrentUser() {
  const result = await authRequest<{ user?: AuthSession }>(
    "session",
    "/api/v1/auth/me",
    {
      method: "GET",
    },
  );

  if (result.ok) {
    return { ok: true as const, data: result.data?.user ?? null };
  }

  return result;
}

/** Unauthenticated: request a sign-in email verification message (anti-enumeration; **200** + generic message). */
export async function requestEmailConfirmation(email: string) {
  return authRequest<AuthMessageResponseBody>(
    "resendConfirmation",
    "/api/v1/auth/request-email-confirmation",
    {
      method: "POST",
      body: JSON.stringify({ email }),
    },
    false,
  );
}

/** Unauthenticated: consume email verification **token** from the link (one-time). */
export async function confirmEmail(token: string) {
  return authRequest<AuthMessageResponseBody>(
    "confirmEmail",
    "/api/v1/auth/confirm-email",
    {
      method: "POST",
      body: JSON.stringify({ token }),
    },
    false,
  );
}

/** Unauthenticated: request a password-reset email (same generic **200** body as confirmation request). */
export async function requestPasswordReset(email: string) {
  return authRequest<AuthMessageResponseBody>(
    "passwordReset",
    "/api/v1/auth/request-password-reset",
    {
      method: "POST",
      body: JSON.stringify({ email }),
    },
    false,
  );
}

/** Unauthenticated: set a new password using the reset **token** from the email link. */
export async function resetPassword(token: string, newPassword: string) {
  return authRequest<AuthMessageResponseBody>(
    "passwordReset",
    "/api/v1/auth/reset-password",
    {
      method: "POST",
      body: JSON.stringify({ token, newPassword }),
    },
    false,
  );
}

export type EmailChangeReauth =
  | { currentPassword: string }
  | { googleCredential: string };

/**
 * Authenticated: start a verified sign-in email change. The current password
 * or a verified Google credential re-authenticates the User; the current email
 * stays authoritative until the emailed link at the new address is confirmed.
 */
export async function requestEmailChange(
  newEmail: string,
  reauth: EmailChangeReauth,
) {
  return authRequest<AuthMessageResponseBody>(
    "emailChange",
    "/api/v1/auth/request-email-change",
    {
      method: "POST",
      body: JSON.stringify({ newEmail, ...reauth }),
    },
  );
}

export type PasswordChangeReauth =
  | { currentPassword: string }
  | { googleCredential: string };

/**
 * Authenticated: set or change the password. The current password or a verified
 * Google credential re-authenticates the User; every other refresh session is
 * revoked while the presented session stays signed in and gains a password.
 */
export async function changePassword(
  newPassword: string,
  confirmPassword: string,
  reauth: PasswordChangeReauth,
) {
  const result = await authRequest<{
    message?: string;
    user?: AuthSession;
  }>("passwordChange", "/api/v1/auth/change-password", {
    method: "POST",
    body: JSON.stringify({ newPassword, confirmPassword, ...reauth }),
  });

  if (result.ok) {
    return { ok: true as const, data: result.data?.user ?? null };
  }

  return result;
}

/**
 * Unauthenticated: consume the pending sign-in email-change **token** from the
 * emailed link (one-time). On success the server revokes existing sessions, so
 * callers must clear the local session and send the user back to sign in.
 */
export async function confirmEmailChange(token: string) {
  return authRequest<AuthMessageResponseBody>(
    "confirmEmailChange",
    "/api/v1/auth/confirm-email-change",
    {
      method: "POST",
      body: JSON.stringify({ token }),
    },
    false,
  );
}

/** Authenticated: resend sign-in email confirmation for the current account (server uses DB email). */
export async function resendEmailConfirmation() {
  return authRequest<AuthMessageResponseBody>(
    "resendConfirmation",
    "/api/v1/auth/resend-email-confirmation",
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );
}

export async function logout() {
  const result = await authRequest<{ message?: string }>(
    "logout",
    "/api/v1/auth/logout",
    {
      method: "POST",
    },
    false
  );

  setAccessToken(null);
  queryClient.clear();
  publishAuthSignOut();
  return result;
}

/** Authenticated self read of the client profile. */
export async function getUserProfile(userId: string) {
  return authRequest<UserProfile>(
    "profileFetch",
    `/api/v1/users/${encodeURIComponent(userId)}`,
    { method: "GET" },
  );
}

/**
 * Authenticated self update of the client profile. The caller supplies the
 * multipart body; the response carries the updated profile, not a new session.
 */
export async function updateUserProfile(userId: string, formData: FormData) {
  return authRequest<{ message?: string; user?: UserProfile }>(
    "profileUpdate",
    `/api/v1/users/${encodeURIComponent(userId)}`,
    { method: "PATCH", body: formData },
  );
}

/**
 * Authenticated self removal of the stored profile photo. The server deletes
 * the remote asset before clearing the stored URL, so a failed deletion leaves
 * the image unchanged.
 */
export async function deleteUserPhoto(userId: string) {
  return authRequest<{ message?: string; user?: UserProfile }>(
    "profilePhotoDelete",
    `/api/v1/users/${encodeURIComponent(userId)}/image`,
    { method: "DELETE" },
  );
}

export function getAccessToken() {
  return accessToken;
}
