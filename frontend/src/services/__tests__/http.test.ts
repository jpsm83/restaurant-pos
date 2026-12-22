import { beforeEach, describe, expect, it, vi } from "vitest";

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
  idempotencySignature?: string;
  idempotencyKey?: string;
  transformRequest?: unknown;
};

type RequestInterceptor = (config: TestRequestConfig) => TestRequestConfig;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function loadHttp() {
  let requestInterceptor: RequestInterceptor | undefined;
  let responseFulfilled:
    | ((response: { config: TestRequestConfig }) => unknown)
    | undefined;
  let responseRejected: ((error: unknown) => Promise<unknown>) | undefined;

  mockCreate.mockReturnValue({
    interceptors: {
      request: {
        use: (fn: RequestInterceptor) => {
          requestInterceptor = fn;
        },
      },
      response: {
        use: (
          onFulfilled: (response: { config: TestRequestConfig }) => unknown,
          onRejected: (error: unknown) => Promise<unknown>,
        ) => {
          responseFulfilled = onFulfilled;
          responseRejected = onRejected;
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
    succeed: (config: TestRequestConfig) =>
      responseFulfilled?.({ config }),
    fail: (error: unknown) => responseRejected?.(error),
  };
}

function headerValue(
  config: TestRequestConfig,
  name: string,
): unknown {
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

  it("creates axios instance with credentials, JSON defaults, and both interceptors", async () => {
    const requestUse = vi.fn();
    const responseUse = vi.fn();
    mockCreate.mockReturnValue({
      interceptors: {
        request: { use: requestUse },
        response: { use: responseUse },
      },
    });
    await import("../http");

    expect(mockCreate).toHaveBeenCalledWith({
      baseURL: "",
      withCredentials: true,
      headers: { "Content-Type": "application/json" },
    });
    expect(requestUse).toHaveBeenCalledTimes(1);
    expect(responseUse).toHaveBeenCalledTimes(1);
  });

  it("attaches bearer token when access token exists", async () => {
    const { request } = await loadHttp();
    mockGetAccessToken.mockReturnValue("jwt-token");

    const result = request({ method: "get", url: "/api/v1/x", headers: {} });
    expect(result.headers.Authorization).toBe("Bearer jwt-token");
  });

  it("mints a UUID Idempotency-Key per new write and leaves reads alone", async () => {
    const { request, succeed } = await loadHttp();

    const read = request({ method: "get", url: "/api/v1/x", headers: {} });
    expect(headerValue(read, "Idempotency-Key")).toBeUndefined();

    const first = request({
      method: "post",
      url: "/api/v1/payments",
      data: { amount: 10 },
      headers: {},
    });
    const firstKey = headerValue(first, "Idempotency-Key");
    expect(firstKey).toMatch(UUID_PATTERN);
    expect(headerValue(first, "X-Idempotency-Key")).toBeUndefined();
    succeed(first);

    const second = request({
      method: "post",
      url: "/api/v1/payments",
      data: { amount: 10 },
      headers: {},
    });
    expect(headerValue(second, "Idempotency-Key")).not.toBe(firstKey);
  });

  it("reuses the same key when retrying a failed act and mints a new one after success", async () => {
    const { request, succeed, fail } = await loadHttp();

    const first = request({
      method: "post",
      url: "/api/v1/payments",
      data: { amount: 10 },
      headers: {},
    });
    const firstKey = headerValue(first, "Idempotency-Key");
    await expect(
      fail({ config: first, response: { status: 500 } }),
    ).rejects.toBeDefined();

    const retry = request({
      method: "post",
      url: "/api/v1/payments",
      data: { amount: 10 },
      headers: {},
    });
    expect(headerValue(retry, "Idempotency-Key")).toBe(firstKey);
    succeed(retry);

    const nextAct = request({
      method: "post",
      url: "/api/v1/payments",
      data: { amount: 10 },
      headers: {},
    });
    expect(headerValue(nextAct, "Idempotency-Key")).not.toBe(firstKey);
  });

  it("uses a new key when the corrected payload differs from the failed act", async () => {
    const { request, fail } = await loadHttp();

    const first = request({
      method: "post",
      url: "/api/v1/payments",
      data: { amount: 10 },
      headers: {},
    });
    const firstKey = headerValue(first, "Idempotency-Key");
    await expect(fail({ config: first })).rejects.toBeDefined();

    const corrected = request({
      method: "post",
      url: "/api/v1/payments",
      data: { amount: 12 },
      headers: {},
    });
    expect(headerValue(corrected, "Idempotency-Key")).not.toBe(firstKey);
  });

  it("keeps a caller-provided standard or legacy key and does not add the other", async () => {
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
      headers: { "X-Idempotency-Key": "venue-create:test" },
    });
    expect(headerValue(legacy, "X-Idempotency-Key")).toBe(
      "venue-create:test",
    );
    expect(headerValue(legacy, "Idempotency-Key")).toBeUndefined();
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
    expect(headerValue(multipart, "Idempotency-Key")).toMatch(UUID_PATTERN);
    expect(multipart.transformRequest).toBe(
      multipartFormDataConfig.transformRequest,
    );
  });
});
