/**
 * Orders DTOs — the request bodies, path params and query the orders routes
 * accept.
 *
 * Strict (unknown keys rejected) and client-settable only: the server-owned
 * fields (`createdByUserId`, `createdAsRole`, `billingStatus`, `orderStatus`,
 * `deleted`, `deletedAt`, `deletedBy`) never appear in a DTO, so a client that
 * sends them gets a `400`. `discountPercentage` is client-settable only on the
 * manual-discount body. ObjectIds inside the order array are
 * validated with the shared ObjectId schema; the per-order key whitelist is
 * enforced here by `z.strictObject`, while `ordersArrValidation` and the
 * price-tolerance check stay in the route as named post-parse checks.
 */
import { z } from "zod";

import { allergensEnums } from "../enums.ts";
import { reasonCode, reasonNote } from "./operationalReasons.ts";
import {
  coercedBooleanSchema,
  coercedIntSchema,
  coercedNumberSchema,
  emptyToUndefined,
  freeTextString,
  objectIdSchema,
  sanitizedString,
} from "./primitives.ts";

const allergenSchema = z.enum(allergensEnums as [string, ...string[]]);

/**
 * A single order line inside `ordersArr`. Mirrors the client-settable subset
 * of the Order model; `businessGoodId`/`addOns` are ObjectIds and the prices
 * are coerced so numeric strings are accepted like the previous handler did.
 */
export const orderItemSchema = z.strictObject({
  businessGoodId: objectIdSchema,
  addOns: z.array(objectIdSchema).optional(),
  orderGrossPrice: coercedNumberSchema,
  orderNetPrice: coercedNumberSchema,
  orderCostPrice: coercedNumberSchema,
  allergens: z.array(allergenSchema).optional(),
  promotionApplyed: sanitizedString().optional(),
  comments: freeTextString().optional(),
});

/**
 * Body for `POST /orders`. `createdByUserId` and `createdAsRole` are derived
 * from the authenticated session, not the body.
 */
export const createOrderBodySchema = z.strictObject({
  ordersArr: z
    .array(orderItemSchema)
    .min(1, "OrdersArr must contain at least one order!"),
  salesInstanceId: objectIdSchema,
  businessId: objectIdSchema,
  dailyReferenceNumber: coercedIntSchema,
});

/** Optional query for order reads: include soft-deleted orders explicitly. */
export const ordersIncludeDeletedQuerySchema = z.strictObject({
  includeDeleted: z.preprocess(emptyToUndefined, coercedBooleanSchema.optional()),
});

/** Path params for `GET`/`DELETE /orders/:orderId`. */
export const orderIdParamsSchema = z.strictObject({
  orderId: objectIdSchema,
});

/**
 * Body for `PATCH /orders/:orderId/manual-discount`.
 *
 * The percentage is client-settable here and only here: every other orders
 * DTO still rejects `discountPercentage`. Catalogue membership and the
 * Other-note rule stay in the operational-reason resolver.
 */
export const applyManualDiscountBodySchema = z.strictObject({
  discountPercentage: coercedNumberSchema
    .gt(0, "Discount percentage must be greater than 0 and at most 100")
    .lte(100, "Discount percentage must be greater than 0 and at most 100"),
  reasonCode,
  reasonNote,
});

/** Path params for `GET /orders/salesInstance/:salesInstanceId`. */
export const ordersBySalesInstanceParamsSchema = z.strictObject({
  salesInstanceId: objectIdSchema,
});

/** Path params for `GET /orders/user/:userId`. */
export const ordersByUserParamsSchema = z.strictObject({
  userId: objectIdSchema,
});

export type OrderItem = z.infer<typeof orderItemSchema>;
export type CreateOrderBody = z.infer<typeof createOrderBodySchema>;
export type OrdersIncludeDeletedQuery = z.infer<
  typeof ordersIncludeDeletedQuerySchema
>;
export type OrderIdParams = z.infer<typeof orderIdParamsSchema>;
export type ApplyManualDiscountBody = z.infer<typeof applyManualDiscountBodySchema>;
export type OrdersBySalesInstanceParams = z.infer<
  typeof ordersBySalesInstanceParamsSchema
>;
export type OrdersByUserParams = z.infer<typeof ordersByUserParamsSchema>;
