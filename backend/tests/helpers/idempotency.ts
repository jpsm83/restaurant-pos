/**
 * Attempt-idempotency helpers for route tests (ADR-0020).
 */
import { expect } from "vitest";
import type { InjectOptions, Response as InjectResponse } from "light-my-request";
import { Types } from "mongoose";
import AttemptIdempotency from "../../src/models/attemptIdempotency.ts";
import { isProblemDetails } from "./problemDetails.ts";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Authorization headers for a route test call, carrying a fresh
 * Idempotency-Key on mutating requests unless the test supplies one to
 * exercise replay or conflict.
 */
export function testRequestHeaders(
  method: string,
  authorization: string,
  idempotencyKey?: string,
): Record<string, string> {
  return {
    authorization,
    ...(MUTATING_METHODS.has(method.toUpperCase())
      ? {
          "Idempotency-Key":
            idempotencyKey ?? new Types.ObjectId().toString(),
        }
      : {}),
  };
}

/**
 * Turn a completed attempt back into an in-flight one so a test can prove a
 * same-key duplicate is refused while still running.
 */
export async function markAttemptInFlight(key: string): Promise<void> {
  await AttemptIdempotency.updateOne(
    { key },
    {
      $set: { state: "pending" },
      $unset: {
        responseStatus: 1,
        responseBody: 1,
        responseContentType: 1,
      },
    },
  );
}

type IdempotentMethod = "POST" | "PATCH" | "DELETE";

interface IdempotentReplayOptions<TState> {
  inject: (options: InjectOptions) => Promise<InjectResponse>;
  request: {
    method: IdempotentMethod;
    url: string;
    authorization: string;
    payload?: Record<string, unknown>;
  };
  key: string;
  expectedStatus: number;
  /** A changed body that must conflict under the same key, when the route takes one. */
  differentPayload?: Record<string, unknown>;
  /**
   * The durable state the act touches. It must stay unchanged after the
   * keyless request and after every retry, conflict, or in-flight refusal.
   */
  readState: () => Promise<TState> | TState;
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

function injectAttempt(
  inject: IdempotentReplayOptions<unknown>["inject"],
  method: IdempotentMethod,
  url: string,
  headers: Record<string, string>,
  payload?: Record<string, unknown>,
): Promise<InjectResponse> {
  return inject({
    method,
    url,
    headers,
    ...(payload === undefined ? {} : { payload }),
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
}: IdempotentReplayOptions<TState>) {
  const { method, url, authorization, payload } = request;
  const initialState = await readState();

  expectProblem(
    await injectAttempt(inject, method, url, { authorization }, payload),
    400,
    "bad-request",
  );
  expect(await readState()).toEqual(initialState);

  const headers = testRequestHeaders(method, authorization, key);
  const first = await injectAttempt(inject, method, url, headers, payload);
  expect(first.statusCode, first.body).toBe(expectedStatus);
  expect(first.headers["idempotency-key"]).toBe(key);
  const stateAfterFirst = await readState();

  const retry = await injectAttempt(inject, method, url, headers, payload);
  expect(retry.statusCode, retry.body).toBe(first.statusCode);
  expect(retry.headers["idempotency-key"]).toBe(key);
  expect(retry.body).toBe(first.body);
  expect(await readState()).toEqual(stateAfterFirst);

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
    expect(await readState()).toEqual(stateAfterFirst);
  }

  await markAttemptInFlight(key);
  const inFlight = await injectAttempt(inject, method, url, headers, payload);
  expectProblem(inFlight, 409, "idempotency-in-progress");
  expect(await readState()).toEqual(stateAfterFirst);

  return {
    first,
    retry,
    different,
    inFlight,
    initialState,
    stateAfterFirst,
  };
}
