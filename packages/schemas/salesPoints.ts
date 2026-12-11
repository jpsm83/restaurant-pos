/**
 * SalesPoints DTOs — venue-scoped request bodies and path params for served
 * sales-point authoring.
 *
 * Strict (unknown keys rejected) and client-settable only: the server-owned
 * `qrCode` never appears in a DTO. Create requires a served type (table, room,
 * bar, seat, counter, spot, other); Delivery and Kiosk are refused here.
 * `businessId` comes from the path, not the body. Name uniqueness among active
 * points of one venue stays in the route.
 */
import { z } from "zod";

import { salesPointTypeEnums } from "../enums.ts";
import {
  coercedBooleanSchema,
  emptyToUndefined,
  objectIdSchema,
  sanitizedString,
  type EnumValues,
} from "./primitives.ts";

/** Served point types creatable from Manage → Sales points (no delivery/kiosk). */
export const servedSalesPointTypeEnums = [
  "table",
  "room",
  "bar",
  "seat",
  "counter",
  "spot",
  "other",
] as const;

const servedSalesPointTypeValues =
  servedSalesPointTypeEnums as unknown as EnumValues;

/**
 * A served `salesPointType`, trimmed and lower-cased. Delivery and values
 * outside the served allow-list (including kiosk) are rejected.
 */
const servedSalesPointTypeSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(
    z.enum(
      servedSalesPointTypeValues,
      `salesPointType must be one of: ${servedSalesPointTypeEnums.join(", ")}`,
    ),
  );

/**
 * Full shared enum (includes delivery) for the update DTO: it coerces and
 * sanitizes only. The served allow-list (delivery and kiosk rejected) is
 * enforced by the edit route. Empty string is treated as "not provided".
 */
const salesPointTypeEnumValues = salesPointTypeEnums as [string, ...string[]];

const salesPointTypeSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(
    z.enum(
      salesPointTypeEnumValues,
      `salesPointType must be one of: ${salesPointTypeEnums.join(", ")}`,
    ),
  );

const optionalSalesPointTypeSchema = z.preprocess(
  (value) =>
    typeof value === "string" && value.trim() === "" ? undefined : value,
  salesPointTypeSchema.optional(),
);

/** Path params for `GET`/`POST /business/:businessId/sales-points`. */
export const salesPointsByBusinessParamsSchema = z.strictObject({
  businessId: objectIdSchema,
});

/** Path params for venue-scoped point id routes (edit and QR reissue). */
export const salesPointIdParamsSchema = z.strictObject({
  businessId: objectIdSchema,
  salesPointId: objectIdSchema,
});

/** Body for `POST /business/:businessId/sales-points`. */
export const createSalesPointBodySchema = z.strictObject({
  salesPointName: sanitizedString("SalesPointName is required!"),
  salesPointType: servedSalesPointTypeSchema,
  selfOrdering: coercedBooleanSchema.optional(),
});

/** Body for `PATCH .../sales-points/:salesPointId` — every field is optional. */
export const updateSalesPointBodySchema = z.strictObject({
  salesPointName: sanitizedString().optional(),
  salesPointType: optionalSalesPointTypeSchema,
  selfOrdering: coercedBooleanSchema.optional(),
});

/** Optional query for sales-point reads: include soft-deleted records explicitly. */
export const salesPointsIncludeDeletedQuerySchema = z.strictObject({
  includeDeleted: z.preprocess(
    emptyToUndefined,
    coercedBooleanSchema.optional(),
  ),
});

/**
 * Body for `POST .../sales-points/:salesPointId/reactivate` — no client fields.
 * A missing or null body is treated as an empty object so the bare call is
 * accepted while unknown keys are still rejected.
 */
export const reactivateSalesPointBodySchema = z.preprocess(
  (value) => (value == null ? {} : value),
  z.strictObject({}),
);

export type CreateSalesPointBody = z.infer<typeof createSalesPointBodySchema>;
export type UpdateSalesPointBody = z.infer<typeof updateSalesPointBodySchema>;
export type SalesPointsByBusinessParams = z.infer<
  typeof salesPointsByBusinessParamsSchema
>;
export type SalesPointIdParams = z.infer<typeof salesPointIdParamsSchema>;
export type SalesPointsIncludeDeletedQuery = z.infer<
  typeof salesPointsIncludeDeletedQuerySchema
>;
export type ReactivateSalesPointBody = z.infer<
  typeof reactivateSalesPointBodySchema
>;
