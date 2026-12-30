import { beforeEach, describe, expect, it, vi } from "vitest";
import { IDEMPOTENCY_KEY_PATTERN } from "@/test/idempotencyTestUtils";

const { mockCreate, mockGetAccessToken } = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockGetAccessToken: vi.fn(),
}));

vi.mock("axios", () => ({
  default: {
    create: (...args: unknown[]) => mockCreate(...args),
  },
}));

vi.mock("@/auth/api", () => ({
  getAccessToken: () => mockGetAccessToken(),
}));

type TestRequestConfig = {
  method?: string;
  url?: string;
  baseURL?: string;
  data?: unknown;
  params?: unknown;
  headers: Record<string, unknown>;
  skipWriteGate?: boolean;
  transformRequest?: unknown;
};

type RequestInterceptor = (config: TestRequestConfig) => TestRequestConfig;

async function loadHttp() {
  let requestInterceptor: RequestInterceptor | undefined;

  mockCreate.mockReturnValue({
    interceptors: {
      request: {
        use: (fn: RequestInterceptor) => {
          requestInterceptor = fn;
        },
      },
    },
  });

  await import("../http");

  return {
    request: (config: TestRequestConfig) => {
      if (!requestInterceptor) throw new Error("missing request interceptor");
      return requestInterceptor(config);
    },
  };
}

function headerValue(config: TestRequestConfig, name: string): unknown {
  const match = Object.keys(config.headers).find(
    (key) => key.toLowerCase() === name.toLowerCase(),
  );
  return match ? config.headers[match] : undefined;
}

describe("http service", () => {
  beforeEach(() => {
    vi.resetModules();
    mockCreate.mockReset();
    mockGetAccessToken.mockReset();
  });

  it("creates axios instance with credentials, JSON defaults, and one request interceptor", async () => {
    const requestUse = vi.fn();
    mockCreate.mockReturnValue({
      interceptors: { request: { use: requestUse } },
    });
    await import("../http");

    expect(mockCreate).toHaveBeenCalledWith({
      baseURL: "",
      withCredentials: true,
      headers: { "Content-Type": "application/json" },
    });
    expect(requestUse).toHaveBeenCalledTimes(1);
  });

  it("attaches bearer token when access token exists", async () => {
    const { request } = await loadHttp();
    mockGetAccessToken.mockReturnValue("jwt-token");

    const result = request({ method: "get", url: "/api/v1/x", headers: {} });
    expect(result.headers.Authorization).toBe("Bearer jwt-token");
  });

  it("mints a UUID Idempotency-Key per new write and leaves reads alone", async () => {
    const { request } = await loadHttp();

    const read = request({ method: "get", url: "/api/v1/x", headers: {} });
    expect(headerValue(read, "Idempotency-Key")).toBeUndefined();

    const first = request({
      method: "post",
      url: "/api/v1/payments",
      data: { amount: 10 },
      headers: {},
    });
    const firstKey = headerValue(first, "Idempotency-Key");
    expect(firstKey).toMatch(IDEMPOTENCY_KEY_PATTERN);
    expect(headerValue(first, "X-Idempotency-Key")).toBeUndefined();

    const second = request({
      method: "post",
      url: "/api/v1/payments",
      data: { amount: 10 },
      headers: {},
    });
    expect(headerValue(second, "Idempotency-Key")).not.toBe(firstKey);
  });

  it("reuses the same key when the request config is retried", async () => {
    const { request } = await loadHttp();

    const config: TestRequestConfig = {
      method: "post",
      url: "/api/v1/payments",
      data: { amount: 10 },
      headers: {},
    };
    const first = request(config);
    const firstKey = headerValue(first, "Idempotency-Key");

    const retry = request({ ...config, headers: { ...config.headers } });
    expect(headerValue(retry, "Idempotency-Key")).toBe(firstKey);
  });

  it("uses a new key for a corrected payload or a new intentional act", async () => {
    const { request } = await loadHttp();

    const first = request({
      method: "post",
      url: "/api/v1/payments",
      data: { amount: 10 },
      headers: {},
    });
    const firstKey = headerValue(first, "Idempotency-Key");

    const corrected = request({
      method: "post",
      url: "/api/v1/payments",
      data: { amount: 12 },
      headers: {},
    });
    expect(headerValue(corrected, "Idempotency-Key")).not.toBe(firstKey);
  });

  it("keeps a caller-provided standard key and migrates a legacy key to the standard name", async () => {
    const { request } = await loadHttp();

    const standard = request({
      method: "patch",
      url: "/api/v1/business/b-1",
      data: {},
      headers: { "Idempotency-Key": "op-123" },
    });
    expect(headerValue(standard, "Idempotency-Key")).toBe("op-123");

    const legacy = request({
      method: "post",
      url: "/api/v1/business",
      data: {},
      headers: { "X-Idempotency-Key": "legacy-key" },
    });
    expect(headerValue(legacy, "Idempotency-Key")).toBe("legacy-key");
    expect(headerValue(legacy, "X-Idempotency-Key")).toBeUndefined();

    const both = request({
      method: "post",
      url: "/api/v1/business",
      data: {},
      headers: {
        "Idempotency-Key": "op-456",
        "X-Idempotency-Key": "legacy-ignored",
      },
    });
    expect(headerValue(both, "Idempotency-Key")).toBe("op-456");
    expect(headerValue(both, "X-Idempotency-Key")).toBeUndefined();
  });

  it("does not key auth/session calls or read-like table POSTs", async () => {
    const { request } = await loadHttp();

    for (const url of [
      "/api/v1/auth/login",
      "/api/v1/auth/google",
      "/api/v1/auth/refresh",
      "/api/v1/auth/logout",
      "/api/v1/auth/set-mode",
      "/api/v1/auth/request-password-reset",
    ]) {
      const result = request({
        method: "post",
        url,
        headers: { "X-Idempotency-Key": "legacy-keep" },
      });
      expect(headerValue(result, "Idempotency-Key")).toBeUndefined();
      expect(headerValue(result, "X-Idempotency-Key")).toBeUndefined();
    }

    const login = request({
      method: "post",
      url: "/api/v1/auth/login",
      data: { email: "a@b.co" },
      headers: {},
    });
    expect(headerValue(login, "Idempotency-Key")).toBeUndefined();

    const signup = request({
      method: "post",
      url: "/api/v1/auth/signup",
      data: { email: "a@b.co" },
      headers: {},
    });
    expect(headerValue(signup, "Idempotency-Key")).toMatch(IDEMPOTENCY_KEY_PATTERN);

    const tableLoad = request({
      method: "post",
      url: "/api/v1/tables/rows",
      data: { page: 1 },
      headers: {},
      skipWriteGate: true,
    });
    expect(headerValue(tableLoad, "Idempotency-Key")).toBeUndefined();
  });

  it("adds a key to multipart requests too", async () => {
    const { multipartFormDataConfig } = await import("../multipartRequest");
    const { request } = await loadHttp();

    const multipart = request({
      ...multipartFormDataConfig,
      method: "post",
      url: "/api/v1/business/b-1/goods",
      data: { field: "value" },
      headers: {},
    });
    expect(headerValue(multipart, "Idempotency-Key")).toMatch(IDEMPOTENCY_KEY_PATTERN);
    expect(multipart.transformRequest).toBe(
      multipartFormDataConfig.transformRequest,
    );
  });
});
