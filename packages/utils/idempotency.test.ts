import { describe, expect, it } from "vitest";
import { isOpenAttemptFailure } from "./idempotency.ts";

describe("isOpenAttemptFailure", () => {
  it.each([undefined, 408, 500, 502, 503])("treats %s as open", (status) => {
    expect(isOpenAttemptFailure(status)).toBe(true);
  });

  it.each([200, 201, 400, 401, 403, 404, 409, 422, 429])(
    "treats %s as settled",
    (status) => {
      expect(isOpenAttemptFailure(status)).toBe(false);
    },
  );
});
