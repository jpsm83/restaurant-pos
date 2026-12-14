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
 * One choice selection on an order line: the group the good offers and the
 * chosen label. Choice selections carry no price, cost, inventory, allergen,
 * or preparation-time effect, so only these two fields are accepted.
 */
export const choiceSelectionSchema = z.strictObject({
  choiceGroupId: objectIdSchema,
  choiceLabel: sanitizedString("Choice label is required!"),
});

/**
 * The client-settable fields shared by every order line DTO: one main good
 * plus optional add-ons, a kitchen comment, and the prices the client
 * computed. Choice selections stay on the draft-line DTO only: a send
 * commits the stored draft and does not accept a new line body.
 */
const orderLineFields = {
  businessGoodId: objectIdSchema,
  addOns: z.array(objectIdSchema).optional(),
  orderGrossPrice: coercedNumberSchema,
  orderNetPrice: coercedNumberSchema,
  orderCostPrice: coercedNumberSchema,
  allergens: z.array(allergenSchema).optional(),
  promotionApplyed: sanitizedString().optional(),
  comments: freeTextString().optional(),
};

/**
 * A single order line inside `ordersArr` (delivery / self-ordering send
 * flows). Mirrors the client-settable subset of the Order model;
 * `businessGoodId`/`addOns` are ObjectIds and the prices are coerced so
 * numeric strings are accepted like the previous handler did.
 */
export const orderItemSchema = z.strictObject(orderLineFields);

/** The client-settable fields of a draft order line: shared line + choices. */
const draftOrderLineFields = {
  ...orderLineFields,
  choiceSelections: z.array(choiceSelectionSchema).optional(),
};

/**
 * Body for `POST /orders` — create one draft order on an open tab. The draft
 * is one main good plus add-ons, choice selections and a kitchen comment; it
 * moves no stock and sits in no batch. `createdByUserId`, `createdAsRole`,
 * `billingStatus` and `orderStatus` are server-owned and rejected.
 */
export const createDraftOrderBodySchema = z.strictObject({
  ...draftOrderLineFields,
  salesInstanceId: objectIdSchema,
  businessId: objectIdSchema,
  dailyReferenceNumber: coercedIntSchema,
});

/**
 * Body for `PATCH /orders/:orderId` — edit a draft's main good, add-ons,
 * choice selections, comment, allergens and prices. Only a `Draft` order may
 * be edited; the sales instance, business and reference number are fixed at
 * create time and never accepted here.
 */
export const editDraftOrderBodySchema = z.strictObject(draftOrderLineFields);

/**
 * Body for `POST /batches` — send a chosen set of draft order ids on one tab.
 *
 * The identification code, fulfilment status, prices, business, and sales
 * instance are all server-owned: the client supplies only the draft ids, and
 * the server issues the code, recomputes the price, and commits the batch.
 * Any client-supplied identification code or status is a rejected unknown key.
 */
export const sendBatchBodySchema = z.strictObject({
  orderIds: z
    .array(objectIdSchema, "orderIds must be an array of ObjectIds")
    .min(1, "At least one order is required to send a batch"),
});

/**
 * Targets of `POST /batches/:batchId/advance`. `Sent` is the slice's start
 * state and is never a client target; the stored `fulfilmentStatus` stays
 * server-owned and is rejected as an unknown key.
 */
export const advanceFulfilmentTargetValues = [
  "Preparing",
  "Ready",
  "Delivered",
] as const;

export const advanceFulfilmentBodySchema = z.strictObject({
  to: z.enum(advanceFulfilmentTargetValues, "Invalid fulfilment advance"),
});

/** Path params for `POST /batches/:batchId/advance`. */
export const batchIdParamsSchema = z.strictObject({
  batchId: objectIdSchema,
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

/**
 * Body for `PATCH /orders/:orderId/void` and `PATCH /orders/:orderId/invitation`.
 *
 * The act (void vs invitation) is the route, not a client field. Catalogue
 * membership, retirement, and the Other-note rule stay in the operational-reason
 * resolver. `billingStatus` is server-owned and rejected.
 */
export const voidOrInvitationBodySchema = z.strictObject({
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

export type ChoiceSelection = z.infer<typeof choiceSelectionSchema>;
export type OrderItem = z.infer<typeof orderItemSchema>;
export type DraftOrderLine = z.infer<typeof editDraftOrderBodySchema>;
export type CreateDraftOrderBody = z.infer<typeof createDraftOrderBodySchema>;
export type EditDraftOrderBody = z.infer<typeof editDraftOrderBodySchema>;
export type SendBatchBody = z.infer<typeof sendBatchBodySchema>;
export type AdvanceFulfilmentBody = z.infer<typeof advanceFulfilmentBodySchema>;
export type BatchIdParams = z.infer<typeof batchIdParamsSchema>;
export type OrdersIncludeDeletedQuery = z.infer<
  typeof ordersIncludeDeletedQuerySchema
>;
export type OrderIdParams = z.infer<typeof orderIdParamsSchema>;
export type ApplyManualDiscountBody = z.infer<typeof applyManualDiscountBodySchema>;
export type VoidOrInvitationBody = z.infer<typeof voidOrInvitationBodySchema>;
export type OrdersBySalesInstanceParams = z.infer<
  typeof ordersBySalesInstanceParamsSchema
>;
export type OrdersByUserParams = z.infer<typeof ordersByUserParamsSchema>;
