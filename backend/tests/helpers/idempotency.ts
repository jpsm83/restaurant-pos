/**
 * Attempt-idempotency helpers for route tests (ADR-0020).
 */
import { expect } from "vitest";
import type { InjectOptions, Response as InjectResponse } from "light-my-request";
import { Types } from "mongoose";
import AttemptIdempotency from "../../src/models/attemptIdempotency.ts";
import { ATTEMPT_LEASE_MS } from "../../src/idempotency/attemptRail.ts";
import { isProblemDetails } from "./problemDetails.ts";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export type TestRequestHeadersOptions = {
  authorization?: string;
  idempotencyKey?: string;
};

function withAuthorization(
  headers: Record<string, string>,
  authorization?: string,
): Record<string, string> {
  return authorization === undefined ? headers : { ...headers, authorization };
}

function withIdempotencyKey(
  headers: Record<string, string>,
  method: string,
  key: string,
): Record<string, string> {
  return MUTATING_METHODS.has(method.toUpperCase())
    ? { ...headers, "Idempotency-Key": key }
    : headers;
}

/**
 * Authorization headers for a route test call, carrying a fresh
 * Idempotency-Key on mutating requests unless the test supplies one to
 * exercise replay or conflict.
 */
export function testRequestHeaders(
  method: string,
  authorizationOrOptions?: string | TestRequestHeadersOptions,
  idempotencyKey?: string,
): Record<string, string> {
  const options =
    authorizationOrOptions !== null &&
    typeof authorizationOrOptions === "object"
      ? authorizationOrOptions
      : { authorization: authorizationOrOptions, idempotencyKey };
  const headers = withAuthorization({}, options.authorization);
  return withIdempotencyKey(
    headers,
    method,
    options.idempotencyKey ?? new Types.ObjectId().toString(),
  );
}

/**
 * Turn a completed attempt back into a pending one so a test can prove a
 * same-key duplicate is refused while live, or reclaimed once its lease has
 * expired.
 */
export async function markAttemptInFlight(
  key: string,
  options: { expired?: boolean } = {},
): Promise<void> {
  const leaseExpiresAt = new Date(
    Date.now() + (options.expired ? -1_000 : ATTEMPT_LEASE_MS),
  );
  await AttemptIdempotency.updateOne(
    { key },
    {
      $set: { state: "pending", leaseExpiresAt },
      $unset: {
        responseStatus: 1,
        responseBody: 1,
        responseContentType: 1,
      },
    },
  );
}

type IdempotentMethod = "POST" | "PATCH" | "DELETE";

type IdempotentPayload = InjectOptions["payload"];
type PayloadInput = IdempotentPayload | (() => IdempotentPayload);

interface IdempotentAttemptOptions {
  inject: (options: InjectOptions) => Promise<InjectResponse>;
  request: {
    method: IdempotentMethod;
    url: string;
    /** Bearer token when the route requires a session. */
    authorization?: string;
    /** Request headers shared by every call, such as multipart content-type. */
    headers?: Record<string, string>;
    /** A body value, or a factory for stream-like bodies such as FormData. */
    payload?: PayloadInput;
  };
  key: string;
  expectedStatus: number;
}

interface IdempotentReplayOptions<TState>
  extends IdempotentAttemptOptions {
  /** A changed body that must conflict under the same key, when the route takes one. */
  differentPayload?: PayloadInput;
  /**
   * The durable state the act touches. It must stay unchanged after the
   * keyless request and after every retry, conflict, or in-flight refusal.
   */
  readState: () => Promise<TState> | TState;
  /**
   * An optional write by another act between the first success and the
   * replay. A replayed handler would overwrite it, so following calls must
   * leave the mutated state untouched.
   */
  mutateBeforeReplay?: () => Promise<void> | void;
}

function expectProblem(
  response: InjectResponse,
  status: number,
  typeSlug: string,
): { type?: string; status?: number } {
  expect(response.statusCode, response.body).toBe(status);
  expect(isProblemDetails(response)).toBe(true);
  const body = response.json<{ type?: string; status?: number }>();
  expect(body.type).toBe(`https://restaurant-pos.app/errors/${typeSlug}`);
  expect(body.status).toBe(status);
  return body;
}

function resolvePayload(payload?: PayloadInput): IdempotentPayload | undefined {
  return typeof payload === "function" ? payload() : payload;
}

function injectAttempt(
  inject: IdempotentReplayOptions<unknown>["inject"],
  method: IdempotentMethod,
  url: string,
  headers: Record<string, string>,
  payload?: PayloadInput,
): Promise<InjectResponse> {
  const body = resolvePayload(payload);
  return inject({
    method,
    url,
    headers,
    ...(body === undefined ? {} : { payload: body }),
  });
}

/**
 * Assert the shared keyed-attempt contract for a route: missing key refuses
 * without mutating, the first call succeeds, same-key retry replays it,
 * changed body conflicts, and an in-flight duplicate conflicts — with the
 * durable state changing only on the first call.
 */
export async function expectIdempotentReplay<TState>({
  inject,
  request,
  key,
  expectedStatus,
  differentPayload,
  readState,
  mutateBeforeReplay,
}: IdempotentReplayOptions<TState>) {
  const { method, url, authorization, payload } = request;
  const baseHeaders = withAuthorization(request.headers ?? {}, authorization);
  const initialState = await readState();

  const missing = await injectAttempt(
    inject,
    method,
    url,
    baseHeaders,
    payload,
  );
  expectProblem(missing, 400, "bad-request");
  expect(await readState()).toEqual(initialState);

  const headers = withIdempotencyKey(baseHeaders, method, key);
  const first = await injectAttempt(inject, method, url, headers, payload);
  expect(first.statusCode, first.body).toBe(expectedStatus);
  expect(first.headers["idempotency-key"]).toBe(key);
  const stateAfterFirst = await readState();

  let stateAfterReplay = stateAfterFirst;
  if (mutateBeforeReplay) {
    await mutateBeforeReplay();
    const mutatedState = await readState();
    expect(mutatedState).not.toEqual(stateAfterFirst);
    stateAfterReplay = mutatedState;
  }

  const retry = await injectAttempt(inject, method, url, headers, payload);
  expect(retry.statusCode, retry.body).toBe(first.statusCode);
  expect(retry.headers["idempotency-key"]).toBe(key);
  expect(retry.body).toBe(first.body);
  expect(await readState()).toEqual(stateAfterReplay);

  let different: InjectResponse | undefined;
  if (differentPayload !== undefined) {
    different = await injectAttempt(
      inject,
      method,
      url,
      headers,
      differentPayload,
    );
    expectProblem(different, 409, "conflict");
    expect(await readState()).toEqual(stateAfterReplay);
  }

  await markAttemptInFlight(key);
  const inFlight = await injectAttempt(inject, method, url, headers, payload);
  expectProblem(inFlight, 409, "idempotency-in-progress");
  expect(await readState()).toEqual(stateAfterReplay);

  return {
    missing,
    first,
    retry,
    different,
    inFlight,
    initialState,
    stateAfterFirst,
    stateAfterReplay,
  };
}

interface LostReplyReplayOptions extends IdempotentAttemptOptions {
  /** Assertions on the committed state after the lost reply and before retry. */
  checkCommitted?: () => Promise<void> | void;
}

/**
 * Assert a keyed act commits and stores its outcome even when the first reply
 * is lost, so the same-key retry replays the committed result.
 */
export async function expectLostReplyReplay({
  inject,
  request,
  key,
  expectedStatus,
  checkCommitted,
}: LostReplyReplayOptions) {
  const { method, url, authorization, payload } = request;
  const headers = withIdempotencyKey(
    withAuthorization(request.headers ?? {}, authorization),
    method,
    key,
  );

  const lost = await injectAttempt(
    inject,
    method,
    url,
    { ...headers, "x-test-fail-response": "1" },
    payload,
  );
  expect(lost.statusCode, lost.body).toBe(500);
  if (checkCommitted) await checkCommitted();

  const retry = await injectAttempt(inject, method, url, headers, payload);
  expect(retry.statusCode, retry.body).toBe(expectedStatus);
  expect(retry.headers["idempotency-key"]).toBe(key);
  return { lost, retry };
}

interface ForbiddenDeclineReplayOptions
  extends Omit<IdempotentAttemptOptions, "expectedStatus"> {
  /** Assertions and fixture changes made before the same-key retry. */
  beforeReplay?: () => Promise<void> | void;
  /** Optional problem-detail check on the first refusal. */
  expectedDetail?: RegExp;
}

/**
 * Assert a keyed 403 domain decline is stored and replays unchanged even after
 * the fixture state that caused it changes.
 */
export async function expectForbiddenDeclineReplay({
  inject,
  request,
  key,
  beforeReplay,
  expectedDetail,
}: ForbiddenDeclineReplayOptions) {
  const { method, url, authorization, payload } = request;
  const headers = withIdempotencyKey(
    withAuthorization(request.headers ?? {}, authorization),
    method,
    key,
  );

  const declined = await injectAttempt(inject, method, url, headers, payload);
  expectProblem(declined, 403, "forbidden");
  if (expectedDetail) {
    expect(declined.json<{ detail?: string }>().detail).toMatch(expectedDetail);
  }
  if (beforeReplay) await beforeReplay();

  const replay = await injectAttempt(inject, method, url, headers, payload);
  expect(replay.statusCode, replay.body).toBe(403);
  expect(replay.headers["idempotency-key"]).toBe(key);
  expect(replay.body).toBe(declined.body);
  return { declined, replay };
}

interface AccessRefusalRetryOptions extends IdempotentAttemptOptions {
  /** Assertions and access changes made before the same-key retry. */
  grantAccess: () => Promise<void> | void;
}

/**
 * Assert a keyed 403 access refusal leaves no stored attempt, so the same key
 * executes after access is granted instead of replaying the refusal.
 */
export async function expectAccessRefusalRetry({
  inject,
  request,
  key,
  expectedStatus,
  grantAccess,
}: AccessRefusalRetryOptions) {
  const { method, url, authorization, payload } = request;
  const headers = withIdempotencyKey(
    withAuthorization(request.headers ?? {}, authorization),
    method,
    key,
  );

  const refused = await injectAttempt(inject, method, url, headers, payload);
  expectProblem(refused, 403, "forbidden");
  await grantAccess();

  const retry = await injectAttempt(inject, method, url, headers, payload);
  expect(retry.statusCode, retry.body).toBe(expectedStatus);
  expect(retry.headers["idempotency-key"]).toBe(key);
  return { refused, retry };
}
