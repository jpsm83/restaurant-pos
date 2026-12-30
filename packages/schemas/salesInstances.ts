/**
 * SalesInstances DTOs — the request bodies and path params the core
 * `salesInstances` routes plus the delivery and self-ordering flows accept.
 *
 * Strict (unknown keys rejected) and client-settable only: the server-owned
 * `dailyReferenceNumber`, `openedByUserId`, `openedAsRole`, `closedByUserId`,
 * `closedAt` and `reservationId` never appear in a DTO, so a
 * client that sends them gets a `400`. ObjectId relations, the status enums and
 * the guest/discount numbers are validated here; the `ordersArrValidation`,
 * `validatePaymentMethodArray`, ownership, role, billing-status, paid>=total
 * and idempotency guards stay in the route as named post-parse checks.
 *
 * Delivery and self-ordering pay carry their attempt key in the shared
 * `Idempotency-Key` header, so no body accepts a client `paymentId`.
 */
import { z } from "zod";

import {
  coercedBooleanSchema,
  coercedIntSchema,
  coercedNumberSchema,
  emptyBodySchema,
  freeTextString,
  objectIdSchema,
  sanitizedString,
} from "./primitives.ts";
import { orderItemSchema } from "./orders.ts";
import { reasonCode, reasonNote } from "./operationalReasons.ts";

/**
 * The salesInstance statuses. Pinned locally so `z.enum` carries the literal
 * union into `z.infer`; the parity test asserts these match the shared
 * `salesInstanceStatusEnums` so the two cannot drift.
 */
export const salesInstanceStatusValues = [
  "Occupied",
  "Reserved",
  "Bill",
  "Closed",
] as const;

export type SalesInstanceStatus = (typeof salesInstanceStatusValues)[number];

const salesInstanceStatusSchema = z.enum(
  salesInstanceStatusValues,
  "Invalid status value!",
);

/**
 * The billing statuses accepted as `ordersNewBillingStatus`. Pinned locally for
 * the literal union; the parity test asserts these match the shared
 * `billingStatusEnums`.
 */
export const ordersNewBillingStatusValues = [
  "Open",
  "Paid",
  "Void",
  "Invitation",
] as const;

const ordersNewBillingStatusSchema = z.enum(
  ordersNewBillingStatusValues,
  "Invalid billing status value!",
);

/**
 * The order status a sales-instance update may set on a committed order.
 * `Draft` is absent: a draft is pre-send and created only through the orders
 * route.
 */
export const ordersNewStatusValues = ["Sent"] as const;

const ordersNewStatusSchema = z.enum(
  ordersNewStatusValues,
  "Invalid order status value!",
);

/** A positive integer guest count. */
const guestCountSchema = coercedIntSchema.positive(
  "Guests must be greater than 0!",
);

/**
 * A single payment method line inside `paymentMethodArr`. The branch/type
 * matching stays in `validatePaymentMethodArray` as a post-parse check.
 */
export const paymentMethodItemSchema = z.strictObject({
  paymentMethodType: sanitizedString(),
  methodBranch: sanitizedString(),
  methodSalesTotal: coercedNumberSchema,
});

/**
 * Body for `POST /salesInstances` (open a staff tab by point id).
 *
 * The server owns the opening status and responsibility: a client cannot set
 * `salesInstanceStatus` or `responsibleByUserId` here, so both are absent from
 * this strict DTO. Guest count is a required positive integer; client name is
 * optional.
 */
export const createSalesInstanceBodySchema = z.strictObject({
  salesPointId: objectIdSchema,
  guests: guestCountSchema,
  businessId: objectIdSchema,
  clientName: sanitizedString().optional(),
});

/**
 * Body for `PATCH /salesInstances/:salesInstanceId` — patch an open staff tab.
 *
 * Only the guest count and client name may be changed on an open tab. The
 * strict object rejects any other key, so a client cannot set
 * `salesInstanceStatus` or `responsibleByUserId` through this path.
 */
export const patchStaffTabBodySchema = z.strictObject({
  guests: guestCountSchema.optional(),
  clientName: sanitizedString().optional(),
});

/** Path params for `GET`/`PATCH`/`DELETE /salesInstances/:salesInstanceId`. */
export const salesInstanceIdParamsSchema = z.strictObject({
  salesInstanceId: objectIdSchema,
});

/**
 * Path params for the tab handover routes
 * (`POST /salesInstances/:salesInstanceId/handover/{request,accept,decline,cancel}`).
 *
 * Handover is explicit request / accept / decline / cancel POSTs next to the
 * instance; the caller is the signed-in Business session, so no body and no
 * `responsibleByUserId` are accepted. The strict object rejects any other key.
 */
export const tabHandoverParamsSchema = z.strictObject({
  salesInstanceId: objectIdSchema,
});

/**
 * Body for `POST /salesInstances/:salesInstanceId/requestBill` — no client
 * fields (see `emptyBodySchema`); the server owns the Occupied → Bill move.
 */
export const requestBillBodySchema = emptyBodySchema;

/**
 * Body for `POST /salesInstances/:salesInstanceId/closeZeroOwedBill` — no
 * client fields; closing is a server-owned act, never a client-set status.
 */
export const closeZeroOwedBillBodySchema = emptyBodySchema;

/**
 * Body for `PATCH /salesInstances/:salesInstanceId`. Every field is optional.
 * Beyond the instance fields it carries the operation parameters
 * (`ordersIdsArr`, `cancel`, `paymentMethodArr`, `toSalesInstanceId`, ...) whose
 * cross-field and ownership rules stay in the route.
 */
export const updateSalesInstanceBodySchema = z.strictObject({
  ordersIdsArr: z.array(objectIdSchema).optional(),
  discountPercentage: coercedNumberSchema.optional(),
  comments: freeTextString().optional(),
  cancel: coercedBooleanSchema.optional(),
  ordersNewBillingStatus: ordersNewBillingStatusSchema.optional(),
  reasonCode: reasonCode.optional(),
  reasonNote,
  ordersNewStatus: ordersNewStatusSchema.optional(),
  paymentMethodArr: z.array(paymentMethodItemSchema).optional(),
  toSalesInstanceId: objectIdSchema.optional(),
  guests: guestCountSchema.optional(),
  salesInstanceStatus: salesInstanceStatusSchema.optional(),
  responsibleByUserId: objectIdSchema.optional(),
  clientName: sanitizedString().optional(),
});

/** Body for `PATCH /salesInstances/:salesInstanceId/transferSalesPoint`. */
export const transferSalesPointBodySchema = z.strictObject({
  salesPointId: objectIdSchema,
});

/** Source selections a receiver-pull transfer can pull. */
export const transferOrdersModeValues = [
  "drafts",
  "batches",
  "fullContents",
] as const;

export type TransferOrdersMode = (typeof transferOrdersModeValues)[number];

const transferOrdersModeSchema = z.enum(
  transferOrdersModeValues,
  "Invalid transfer mode!",
);

/** Selections are sets: sorted unique ids, with an empty selection omitted. */
function canonicalTransferOrdersIds(
  ids: readonly string[] | undefined,
): string[] | undefined {
  if (!ids) return undefined;
  const unique = [...new Set(ids)].sort();
  return unique.length > 0 ? unique : undefined;
}

export interface CanonicalTransferOrdersBody {
  sourceSalesInstanceId: string;
  mode: TransferOrdersMode;
  orderIds?: string[];
  batchIds?: string[];
}

/**
 * Canonical transfer body shared by the client key/body builder and the
 * server schema, so both agree on the set-like selection shape.
 */
export function canonicalTransferOrdersBody(input: {
  sourceSalesInstanceId: string;
  mode: TransferOrdersMode;
  orderIds?: readonly string[];
  batchIds?: readonly string[];
}): CanonicalTransferOrdersBody {
  const orderIds = canonicalTransferOrdersIds(input.orderIds);
  const batchIds = canonicalTransferOrdersIds(input.batchIds);
  return {
    sourceSalesInstanceId: input.sourceSalesInstanceId,
    mode: input.mode,
    ...(orderIds ? { orderIds } : {}),
    ...(batchIds ? { batchIds } : {}),
  };
}

/**
 * Body for `POST /salesInstances/:salesInstanceId/transferOrders` — the
 * receiver-pull transfer. The path tab is the destination; the caller names
 * the source tab and what to pull from it: `drafts` (selected draft order
 * ids), `batches` (selected sent batch ids, moved whole), or `fullContents`
 * (every draft and not-yet-paid batch, no ids). The mode selects exactly one
 * of those shapes, so ids for another mode are rejected here rather than
 * silently ignored. Selected ids are canonical sets regardless of order or
 * duplicates. Tab statuses and balances are server-owned.
 */
export const transferOrdersBodySchema = z
  .strictObject({
    sourceSalesInstanceId: objectIdSchema,
    mode: transferOrdersModeSchema,
    orderIds: z.array(objectIdSchema).optional(),
    batchIds: z.array(objectIdSchema).optional(),
  })
  .refine(
    (body) =>
      (body.mode !== "drafts" ||
        ((body.orderIds?.length ?? 0) > 0 && !(body.batchIds?.length))) &&
      (body.mode !== "batches" ||
        ((body.batchIds?.length ?? 0) > 0 && !(body.orderIds?.length))) &&
      (body.mode !== "fullContents" ||
        (!(body.orderIds?.length) && !(body.batchIds?.length))),
    "Select drafts, batches, or full contents to pull.",
  )
  .transform((body) => canonicalTransferOrdersBody(body));

/**
 * A delivery address. Mirrors the Address model's required/optional fields;
 * every text field is sanitized at the boundary.
 */
export const deliveryAddressSchema = z.strictObject({
  country: sanitizedString("Country is required!"),
  state: sanitizedString("State is required!"),
  city: sanitizedString("City is required!"),
  street: sanitizedString("Street is required!"),
  buildingNumber: sanitizedString("Building number is required!"),
  doorNumber: sanitizedString().optional(),
  complement: sanitizedString().optional(),
  postCode: sanitizedString("Postcode is required!"),
  region: sanitizedString().optional(),
  additionalDetails: freeTextString().optional(),
  coordinates: z.tuple([coercedNumberSchema, coercedNumberSchema]).optional(),
});

/** Path params for the self-ordering routes. */
export const selfOrderingLocationIdParamsSchema = z.strictObject({
  selfOrderingLocationId: objectIdSchema,
});

/**
 * Body for `POST /salesInstances/selfOrderingLocation/:selfOrderingLocationId/openTable`.
 * An on-duty employee opens a staff tab scanned from a point's QR; `guests`
 * defaults to 1 and `clientName` is optional. The server owns the opening
 * status and responsibility, so neither appears here.
 */
export const openSelfOrderingTableBodySchema = z.strictObject({
  businessId: objectIdSchema,
  guests: guestCountSchema.default(1),
  clientName: sanitizedString().optional(),
});

/**
 * Body for `POST /salesInstances/delivery`. `ordersArr` and `paymentMethodArr`
 * are validated at the boundary; `ordersArrValidation`,
 * `validatePaymentMethodArray` and the paid>=total check stay in the route.
 * The route is keyed through the shared attempt rail, not a body key.
 */
export const createDeliveryOrderBodySchema = z.strictObject({
  businessId: objectIdSchema,
  ordersArr: z.array(orderItemSchema),
  paymentMethodArr: z.array(paymentMethodItemSchema),
  deliveryAddress: deliveryAddressSchema.optional(),
});

/**
 * Body for `POST /salesInstances/selfOrderingLocation/:selfOrderingLocationId`
 * (customer QR self-order). The same boundary/post-parse split as delivery.
 * The route is keyed through the shared attempt rail, not a body key.
 */
export const createSelfOrderBodySchema = z.strictObject({
  businessId: objectIdSchema,
  ordersArr: z.array(orderItemSchema),
  paymentMethodArr: z.array(paymentMethodItemSchema),
});

/** Path params for `GET /salesInstances/business/:businessId`. */
export const salesInstancesByBusinessParamsSchema = z.strictObject({
  businessId: objectIdSchema,
});

/** Path params for `GET /salesInstances/user/:userId`. */
export const salesInstancesByUserParamsSchema = z.strictObject({
  userId: objectIdSchema,
});

/** Optional query for sales-instance reads: include soft-deleted records explicitly. */
export const salesInstancesIncludeDeletedQuerySchema = z.strictObject({
  includeDeleted: coercedBooleanSchema.optional(),
});

export type CreateSalesInstanceBody = z.infer<
  typeof createSalesInstanceBodySchema
>;
export type PatchStaffTabBody = z.infer<typeof patchStaffTabBodySchema>;
export type UpdateSalesInstanceBody = z.infer<
  typeof updateSalesInstanceBodySchema
>;
export type SalesInstanceIdParams = z.infer<typeof salesInstanceIdParamsSchema>;
export type TabHandoverParams = z.infer<typeof tabHandoverParamsSchema>;
export type RequestBillBody = z.infer<typeof requestBillBodySchema>;
export type CloseZeroOwedBillBody = z.infer<
  typeof closeZeroOwedBillBodySchema
>;
export type TransferSalesPointBody = z.infer<
  typeof transferSalesPointBodySchema
>;
export type TransferOrdersBody = z.infer<typeof transferOrdersBodySchema>;
export type DeliveryAddress = z.infer<typeof deliveryAddressSchema>;
export type SelfOrderingLocationIdParams = z.infer<
  typeof selfOrderingLocationIdParamsSchema
>;
export type OpenSelfOrderingTableBody = z.infer<
  typeof openSelfOrderingTableBodySchema
>;
export type CreateDeliveryOrderBody = z.infer<
  typeof createDeliveryOrderBodySchema
>;
export type CreateSelfOrderBody = z.infer<typeof createSelfOrderBodySchema>;
export type SalesInstancesByBusinessParams = z.infer<
  typeof salesInstancesByBusinessParamsSchema
>;
export type SalesInstancesByUserParams = z.infer<
  typeof salesInstancesByUserParamsSchema
>;
export type SalesInstancesIncludeDeletedQuery = z.infer<
  typeof salesInstancesIncludeDeletedQuerySchema
>;
