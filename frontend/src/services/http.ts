/**
 * HTTP transport for **`src/services`**: API modules use this `http` instance so Bearer tokens,
 * `baseURL`, and cookies stay consistent.
 *
 * ## Wiring
 * - **Token:** interceptor uses `getAccessToken()` from `auth/api.ts` (module singleton, not Context).
 * - **Cookies:** `withCredentials: true` for the HttpOnly refresh cookie.
 * - **Write gate:** signed-in domain writes leave only while this tab is live-and-resynced.
 *   Session auth and table-load POSTs (`skipWriteGate`) are not writes.
 * - **Attempt idempotency (ADR-0020):** writes without a caller-supplied key receive a fresh
 *   `Idempotency-Key` UUID. Flows that must reuse one key across retries get it from
 *   `runKeyedAttempt`. Callers sending the legacy `X-Idempotency-Key` are migrated to the
 *   standard header on keyed writes; first-party requests never send the legacy name.
 * - **Consumers:** portfolio, business profile, POS, notifications, and service layers that
 *   call this instance directly or through `runKeyedAttempt`.
 *
 * **Convention:** UI uses React Query hooks that call async functions wrapping `http`. `auth/api.ts`
 * keeps its `fetch` transport for auth and uses the same `runKeyedAttempt` helper for its keyed writes.
 */
import axios, { type AxiosRequestConfig } from "axios";
import { getAccessToken } from "@/auth/api";
import { assertWritesAllowed } from "@/live/writeGate";
import {
  IDEMPOTENCY_KEY_HEADER,
  createIdempotencyKey,
} from "./idempotencyKey";

declare module "axios" {
  interface AxiosRequestConfig {
    /** Table load POSTs and other reads that happen to use POST. */
    skipWriteGate?: boolean;
  }
}

const LEGACY_IDEMPOTENCY_HEADER = "X-Idempotency-Key";

const SESSION_AUTH_PATHS = [
  "/api/v1/auth/login",
  "/api/v1/auth/signup",
  "/api/v1/auth/refresh",
  "/api/v1/auth/logout",
  "/api/v1/auth/request-password-reset",
  "/api/v1/auth/reset-password",
  "/api/v1/auth/confirm-email",
  "/api/v1/auth/request-email-confirmation",
  "/api/v1/auth/resend-email-confirmation",
  "/api/v1/auth/live-ticket",
] as const;

/** Auth/session calls outside required key replay (ADR-0020 §7). */
const NON_KEYED_AUTH_PATHS = [
  "/api/v1/auth/login",
  "/api/v1/auth/google",
  "/api/v1/auth/refresh",
  "/api/v1/auth/live-ticket",
  "/api/v1/auth/logout",
  "/api/v1/auth/set-mode",
  "/api/v1/auth/request-email-confirmation",
  "/api/v1/auth/resend-email-confirmation",
  "/api/v1/auth/request-password-reset",
] as const;

function requestPath(url?: string): string {
  if (!url) return "";
  try {
    return new URL(url, "http://local.invalid").pathname;
  } catch {
    return url.split("?")[0] ?? url;
  }
}

function isMutatingMethod(method?: string): boolean {
  const normalized = (method ?? "get").toLowerCase();
  return (
    normalized === "post" ||
    normalized === "put" ||
    normalized === "patch" ||
    normalized === "delete"
  );
}

function isSessionAuthRequest(url?: string): boolean {
  const path = requestPath(url);
  return SESSION_AUTH_PATHS.includes(path as (typeof SESSION_AUTH_PATHS)[number]);
}

function shouldGateWrite(config: AxiosRequestConfig): boolean {
  if (config.skipWriteGate) return false;
  if (!isMutatingMethod(config.method)) return false;
  if (isSessionAuthRequest(config.url)) return false;
  return true;
}

function shouldAttachIdempotencyKey(config: AxiosRequestConfig): boolean {
  if (config.skipWriteGate) return false;
  if (!isMutatingMethod(config.method)) return false;
  const path = requestPath(config.url);
  return !NON_KEYED_AUTH_PATHS.includes(
    path as (typeof NON_KEYED_AUTH_PATHS)[number],
  );
}

function readHeader(config: AxiosRequestConfig, name: string): unknown {
  const headers = config.headers as unknown;
  if (!headers) return undefined;
  if (
    typeof headers === "object" &&
    "get" in headers &&
    typeof (headers as { get?: unknown }).get === "function"
  ) {
    return (headers as { get: (key: string) => unknown }).get(name) ?? undefined;
  }
  if (typeof headers === "object") {
    const record = headers as Record<string, unknown>;
    const match = Object.keys(record).find(
      (key) => key.toLowerCase() === name.toLowerCase(),
    );
    return match ? record[match] : undefined;
  }
  return undefined;
}

function hasTextHeader(config: AxiosRequestConfig, name: string): boolean {
  const value = readHeader(config, name);
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) {
    return value.some(
      (entry) => typeof entry === "string" && entry.trim().length > 0,
    );
  }
  return value !== undefined && value !== null;
}

function writeHeader(
  config: AxiosRequestConfig,
  name: string,
  value: string,
): void {
  const headers = config.headers as unknown;
  if (
    headers &&
    typeof headers === "object" &&
    "set" in headers &&
    typeof (headers as { set?: unknown }).set === "function"
  ) {
    (headers as { set: (key: string, val: string) => void }).set(name, value);
    return;
  }
  const record =
    headers && typeof headers === "object"
      ? (headers as Record<string, unknown>)
      : {};
  config.headers = { ...record, [name]: value } as AxiosRequestConfig["headers"];
}

function deleteHeader(config: AxiosRequestConfig, name: string): void {
  const headers = config.headers as unknown;
  if (!headers || typeof headers !== "object") return;
  if (
    "delete" in headers &&
    typeof (headers as { delete?: unknown }).delete === "function"
  ) {
    (headers as { delete: (key: string) => void }).delete(name);
    return;
  }
  const record = headers as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (key.toLowerCase() === name.toLowerCase()) delete record[key];
  }
}

function migrateLegacyIdempotencyHeader(config: AxiosRequestConfig): void {
  if (!hasTextHeader(config, LEGACY_IDEMPOTENCY_HEADER)) return;
  const legacy = readHeader(config, LEGACY_IDEMPOTENCY_HEADER);
  deleteHeader(config, LEGACY_IDEMPOTENCY_HEADER);
  const legacyKey =
    typeof legacy === "string" && legacy.trim().length > 0
      ? legacy
      : undefined;
  if (
    !legacyKey ||
    !shouldAttachIdempotencyKey(config) ||
    hasTextHeader(config, IDEMPOTENCY_KEY_HEADER)
  ) {
    return;
  }
  writeHeader(config, IDEMPOTENCY_KEY_HEADER, legacyKey);
}

function attachIdempotencyKey(config: AxiosRequestConfig): void {
  migrateLegacyIdempotencyHeader(config);
  if (!shouldAttachIdempotencyKey(config)) return;
  if (hasTextHeader(config, IDEMPOTENCY_KEY_HEADER)) return;
  writeHeader(config, IDEMPOTENCY_KEY_HEADER, createIdempotencyKey());
}

export const http = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL ?? "",
  withCredentials: true,
  headers: {
    "Content-Type": "application/json",
  },
});

http.interceptors.request.use((config) => {
  const token = getAccessToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  if (shouldGateWrite(config)) {
    assertWritesAllowed();
  }
  attachIdempotencyKey(config);
  return config;
});
