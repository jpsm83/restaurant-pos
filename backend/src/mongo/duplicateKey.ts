/**
 * MongoDB duplicate-key (E11000) detection for unique-index races.
 *
 * Shared platform helper. Current callers:
 * - Auth email-change confirmation (`auth/confirmEmailChange.ts`), where a
 *   concurrent claim of the same sign-in email surfaces as E11000.
 * - Venue goods uniqueness races (business goods, choice groups, and
 *   subcategories routes) and served sales-point names, where concurrent
 *   creates or renames of the same unique key surface as E11000 and are
 *   mapped to a conflict response.
 * - Subcategory tree builder (`subcategories/subcategoryTree.ts`), where a
 *   concurrent label rename surfaces as E11000 on the unique index.
 * - Attempt-idempotency rail (`idempotency/attemptRail.ts`), where a
 *   concurrent reservation of the same attempt key surfaces as E11000.
 * - Owner Company create/update (`owners/ownerCompanyCreation.ts`,
 *   `owners/updateOwnerCompany.ts`) and employee membership writes
 *   (`routes/v1/employees.ts`), where partial unique indexes surface as E11000.
 *
 * Detecting E11000 here is intentional infrastructure, not a goods-only side effect.
 */
export function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}
