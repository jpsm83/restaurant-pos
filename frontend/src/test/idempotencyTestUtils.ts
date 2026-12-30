import { expect } from "vitest";

type PostMock = { mock: { calls: unknown[][] } };

interface IdempotencyRequestConfig {
  headers?: Record<string, unknown>;
}

/**
 * Shared helpers for tests that inspect the Idempotency-Key sent on writes.
 */

/** The UUID shape first-party clients use for `Idempotency-Key`. */
export const IDEMPOTENCY_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Read a request header from a mocked HTTP call's config argument. */
export function callHeader(
  call: unknown[],
  configIndex: number,
  header = "Idempotency-Key",
): unknown {
  return (
    call[configIndex] as { headers?: Record<string, unknown> } | undefined
  )?.headers?.[header];
}

export function makeIdempotencyTestHelpers(mockPost: PostMock) {
  function idempotencyKeysFor(url: string): unknown[] {
    return mockPost.mock.calls
      .filter(([callUrl]) => callUrl === url)
      .map(
        ([, , config]) =>
          (config as IdempotencyRequestConfig | undefined)?.headers?.[
            "Idempotency-Key"
          ],
      );
  }

  function keyedWriteConfig() {
    return expect.objectContaining({
      headers: expect.objectContaining({
        "Idempotency-Key": expect.any(String),
      }),
    });
  }

  function expectReusedIdempotencyKey(url: string): void {
    const keys = idempotencyKeysFor(url);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
  }

  return { idempotencyKeysFor, keyedWriteConfig, expectReusedIdempotencyKey };
}
