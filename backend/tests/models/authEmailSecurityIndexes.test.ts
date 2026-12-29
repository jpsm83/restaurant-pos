/**
 * Sparse indexes on User auth-email token fields and the Business contact
 * verification token. Business holds no sign-in credentials.
 */
import { describe, it, expect, beforeAll } from "vitest";
import User from "../../src/models/user.ts";
import Business from "../../src/models/business.ts";

async function listIndexSpecs(collection: {
  listIndexes: () => { toArray: () => Promise<Record<string, unknown>[]> };
}) {
  return collection.listIndexes().toArray();
}

function findSparseSingleFieldIndex(
  indexes: Record<string, unknown>[],
  field: string,
): Record<string, unknown> | undefined {
  return indexes.find((ix) => {
    const key = ix.key as Record<string, number> | undefined;
    if (!key || typeof key !== "object") return false;
    const keys = Object.keys(key);
    return keys.length === 1 && keys[0] === field && key[field] === 1;
  });
}

describe("Auth email security indexes", () => {
  beforeAll(async () => {
    await User.syncIndexes();
    await Business.syncIndexes();
  });

  it("User defines sparse indexes on auth email token fields", async () => {
    const indexes = await listIndexSpecs(User.collection);
    const confirmIx = findSparseSingleFieldIndex(indexes, "verificationToken");
    const resetIx = findSparseSingleFieldIndex(indexes, "resetPasswordToken");
    const changeIx = findSparseSingleFieldIndex(indexes, "pendingEmailToken");
    const spentConfirmIx = findSparseSingleFieldIndex(
      indexes,
      "spentVerificationTokenHash",
    );
    const spentResetIx = findSparseSingleFieldIndex(
      indexes,
      "spentResetPasswordTokenHash",
    );
    const spentChangeIx = findSparseSingleFieldIndex(
      indexes,
      "spentPendingEmailTokenHash",
    );

    for (const index of [
      confirmIx,
      resetIx,
      changeIx,
      spentConfirmIx,
      spentResetIx,
      spentChangeIx,
    ]) {
      expect(index).toBeDefined();
      expect(index?.sparse).toBe(true);
    }
  });

  it("Business defines a sparse contact verification token index and no auth-email token indexes", async () => {
    const indexes = await listIndexSpecs(Business.collection);

    const contactIx = findSparseSingleFieldIndex(
      indexes,
      "contactVerificationToken",
    );
    const spentContactIx = findSparseSingleFieldIndex(
      indexes,
      "spentContactVerificationTokenHash",
    );
    expect(contactIx).toBeDefined();
    expect(contactIx?.sparse).toBe(true);
    expect(spentContactIx).toBeDefined();
    expect(spentContactIx?.sparse).toBe(true);

    expect(
      findSparseSingleFieldIndex(indexes, "verificationToken"),
    ).toBeUndefined();
    expect(
      findSparseSingleFieldIndex(indexes, "resetPasswordToken"),
    ).toBeUndefined();
    expect(
      findSparseSingleFieldIndex(indexes, "pendingEmailToken"),
    ).toBeUndefined();
  });
});
