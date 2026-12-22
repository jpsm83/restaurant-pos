/**
 * HTTP transport for **`src/services`**: API modules use this `http` instance so Bearer tokens,
 * `baseURL`, and cookies stay consistent.
 *
 * ## Wiring
 * - **Token:** interceptor uses `getAccessToken()` from `auth/api.ts` (module singleton, not Context).
 * - **Cookies:** `withCredentials: true` for the HttpOnly refresh cookie.
 * - **Write gate:** signed-in domain writes leave only while this tab is live-and-resynced.
 *   Session auth and table-load POSTs (`skipWriteGate`) are not writes.
 * - **Attempt idempotency (ADR-0020):** every write mints one `Idempotency-Key` UUID per
 *   intentional act. A retry of a failed act reuses that key (and body); a new act or a corrected
 *   payload gets a new one. Existing legacy `X-Idempotency-Key` callers keep their key.
 * - **Consumers:** `authMode.ts`, `businessService.ts`, `schedulesService.ts`.
 *
 * **Convention:** UI uses React Query hooks that call async functions wrapping `http`. `auth/api.ts`
 * may still use `fetch` for legacy auth until migrated.
 */
import axios, { type AxiosRequestConfig } from "axios";
import { getAccessToken } from "@/auth/api";
import { assertWritesAllowed } from "@/live/writeGate";

declare module "axios" {
  interface AxiosRequestConfig {
    /** Table load POSTs and other reads that happen to use POST. */
    skipWriteGate?: boolean;
    /** Internal: request identity used to reuse a key on retry. */
    idempotencySignature?: string;
    /** Internal: the key this helper attached to the request. */
    idempotencyKey?: string;
  }
}

const IDEMPOTENCY_HEADER = "Idempotency-Key";
const LEGACY_IDEMPOTENCY_HEADER = "X-Idempotency-Key";
const ATTEMPT_KEY_TTL_MS = 24 * 60 * 60 * 1000;

interface RememberedAttempt {
  key: string;
  createdAt: number;
}

const retryableAttemptKeys = new Map<string, RememberedAttempt>();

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

function mintUuid(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex
    .slice(6, 8)
    .join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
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

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(",")}]`;
  }
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function bodySignature(data: unknown): string {
  if (data === undefined || data === null) return "";
  if (typeof FormData !== "undefined" && data instanceof FormData) {
    const parts: string[] = [];
    for (const [name, value] of data.entries()) {
      if (typeof value === "string") {
        parts.push(`${name}=s:${value}`);
      } else if (typeof Blob !== "undefined" && value instanceof Blob) {
        const file = value as File;
        parts.push(
          `${name}=f:${file.name ?? ""}:${value.size}:${value.type}:${
            file.lastModified ?? ""
          }`,
        );
      } else {
        parts.push(`${name}=${String(value)}`);
      }
    }
    return `form:${parts.join("&")}`;
  }
  if (typeof data === "string") return `str:${data}`;
  if (typeof data === "object") return `json:${stableStringify(data)}`;
  return `prim:${String(data)}`;
}

function requestSignature(config: AxiosRequestConfig): string {
  const method = (config.method ?? "get").toLowerCase();
  const params = config.params ? stableStringify(config.params) : "";
  return `${method} ${config.baseURL ?? ""}${config.url ?? ""}?${params}#${bodySignature(config.data)}`;
}

function pruneRememberedAttempts(now: number): void {
  for (const [signature, attempt] of retryableAttemptKeys) {
    if (now - attempt.createdAt >= ATTEMPT_KEY_TTL_MS) {
      retryableAttemptKeys.delete(signature);
    }
  }
}

function attachIdempotencyKey(config: AxiosRequestConfig): void {
  if (!isMutatingMethod(config.method)) return;
  if (
    hasTextHeader(config, IDEMPOTENCY_HEADER) ||
    hasTextHeader(config, LEGACY_IDEMPOTENCY_HEADER)
  ) {
    return;
  }

  const now = Date.now();
  pruneRememberedAttempts(now);
  const signature = requestSignature(config);
  const remembered = retryableAttemptKeys.get(signature);
  const key =
    remembered && now - remembered.createdAt < ATTEMPT_KEY_TTL_MS
      ? remembered.key
      : mintUuid();

  writeHeader(config, IDEMPOTENCY_HEADER, key);
  config.idempotencySignature = signature;
  config.idempotencyKey = key;
}

function attachedKey(config: AxiosRequestConfig | undefined): string | undefined {
  if (!config) return undefined;
  if (config.idempotencyKey) return config.idempotencyKey;
  const standard = readHeader(config, IDEMPOTENCY_HEADER);
  return typeof standard === "string" && standard.trim().length > 0
    ? standard
    : undefined;
}

function signatureFor(config: AxiosRequestConfig): string | undefined {
  if (config.idempotencySignature) return config.idempotencySignature;
  // Only requests that carry our attached standard key are tracked.
  const key = attachedKey(config);
  if (!key) return undefined;
  return requestSignature(config);
}

function shouldRememberFailedAttempt(status: number | undefined): boolean {
  if (status === undefined) return true;
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

function forgetAttempt(config: AxiosRequestConfig | undefined): void {
  if (!config) return;
  const signature = signatureFor(config);
  if (!signature) return;
  const key = attachedKey(config);
  const remembered = retryableAttemptKeys.get(signature);
  if (!remembered || !key || remembered.key === key) {
    retryableAttemptKeys.delete(signature);
  }
}

function errorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const response = (error as { response?: { status?: unknown } }).response;
  return typeof response?.status === "number" ? response.status : undefined;
}

function rememberFailedAttempt(error: unknown): void {
  if (!error || typeof error !== "object") return;
  const config = (error as { config?: AxiosRequestConfig }).config;
  if (!config) return;
  const signature = signatureFor(config);
  const key = attachedKey(config);
  if (!signature || !key) return;
  if (shouldRememberFailedAttempt(errorStatus(error))) {
    retryableAttemptKeys.set(signature, { key, createdAt: Date.now() });
  } else {
    forgetAttempt(config);
  }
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

http.interceptors.response.use(
  (response) => {
    forgetAttempt(response.config);
    return response;
  },
  (error) => {
    rememberFailedAttempt(error);
    return Promise.reject(error);
  },
);
