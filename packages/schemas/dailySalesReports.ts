/**
 * DailySalesReports DTOs — the request bodies, path params and query the
 * `dailySalesReports` routes accept.
 *
 * Strict (unknown keys rejected) and client-settable only: the report document
 * fields — `dailyReferenceNumber`, `workDay`, `isDailyReportOpen`, the actor
 * report buckets (`employeesDailySalesReport`, `deliveryDailySalesReport`,
 * `selfOrderingSalesReport`), the business totals and the timestamps — never
 * appear as writable DTO fields, so a client that sends them gets a `400`. The
 * query DTO exposes `workDay` and `dailyReferenceNumber*` only as read-only
 * filters. The DTOs own per-field shape and types — ObjectId relations, the
 * `userIds` ObjectId array, the date-only query shape, and the reference-number
 * query coercion. Cross-field and database-dependent rules stay in the route as
 * named post-parse checks: the manager/business-match guards and the
 * `startDate <= endDate` / `dailyReferenceNumberFrom <= dailyReferenceNumberTo`
 * range rules. Business-local work-day resolution and legacy fallback live in
 * the dailySalesReports domain module.
 */
import { z } from "zod";

import {
  calendarDateSchema,
  coercedIntSchema,
  emptyToUndefined,
  objectIdSchema,
  coercedBooleanSchema,
} from "./primitives.ts";

/**
 * A plain calendar date (`YYYY-MM-DD`). An ambiguous date-time string — with or
 * without an offset — is rejected rather than guessed: the business-local
 * resolution to UTC day bounds needs an unambiguous date, and happens in the
 * route against the business's own timezone.
 */
const calendarDateQuerySchema = z.preprocess(
  emptyToUndefined,
  calendarDateSchema.optional(),
);

/** An optional integer reference number; an empty string means "not provided". */
const referenceNumberQuerySchema = z.preprocess(
  emptyToUndefined,
  coercedIntSchema.optional(),
);

/** Path params for `GET`/`DELETE` and the report-mutating `PATCH` routes. */
export const dailySalesReportIdParamsSchema = z.strictObject({
  dailySalesReportId: objectIdSchema,
});

/** Path params for `GET /dailySalesReports/business/:businessId`. */
export const dailySalesReportsBusinessParamsSchema = z.strictObject({
  businessId: objectIdSchema,
});

/**
 * Body for `PATCH /dailySalesReports/:dailySalesReportId/calculateUsersReport`.
 * `userIds` must be a non-empty array of ObjectIds.
 */
export const calculateUsersReportBodySchema = z.strictObject({
  userIds: z.array(objectIdSchema).min(1, "User IDs must be a non-empty array!"),
});

/**
 * Query for `GET /dailySalesReports/business/:businessId`. `workDay` selects a
 * single business-local calendar day; `startDate`/`endDate` select an
 * inclusive business-local range (legacy reports fall back to their creation
 * date in the venue timezone). Reference numbers are coerced to integers. The
 * range rules stay in the route as post-parse checks.
 */
export const dailySalesReportsBusinessQuerySchema = z.strictObject({
  workDay: calendarDateQuerySchema,
  startDate: calendarDateQuerySchema,
  endDate: calendarDateQuerySchema,
  dailyReferenceNumber: referenceNumberQuerySchema,
  dailyReferenceNumberFrom: referenceNumberQuerySchema,
  dailyReferenceNumberTo: referenceNumberQuerySchema,
  includeDeleted: z.preprocess(emptyToUndefined, coercedBooleanSchema.optional()),
});

/** Optional query for report reads: include soft-deleted records explicitly. */
export const dailySalesReportsIncludeDeletedQuerySchema = z.strictObject({
  includeDeleted: z.preprocess(emptyToUndefined, coercedBooleanSchema.optional()),
});

export type DailySalesReportIdParams = z.infer<
  typeof dailySalesReportIdParamsSchema
>;
export type DailySalesReportsBusinessParams = z.infer<
  typeof dailySalesReportsBusinessParamsSchema
>;
export type CalculateUsersReportBody = z.infer<
  typeof calculateUsersReportBodySchema
>;
export type DailySalesReportsBusinessQuery = z.infer<
  typeof dailySalesReportsBusinessQuerySchema
>;
export type DailySalesReportsIncludeDeletedQuery = z.infer<
  typeof dailySalesReportsIncludeDeletedQuerySchema
>;
