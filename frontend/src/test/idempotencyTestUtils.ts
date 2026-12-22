import { expect } from "vitest";

type PostMock = { mock: { calls: unknown[][] } };

interface IdempotencyRequestConfig {
  headers?: Record<string, unknown>;
}

/**
 * Shared assertions for POS/Host page tests that mock the HTTP client and
 * inspect the Idempotency-Key sent on keyed writes.
 */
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
