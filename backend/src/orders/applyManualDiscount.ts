/**
 * Apply one percentage manual discount to a single still-open order.
 *
 * The net price is `max(gross − gross·pct/100, 0)`, taken from the stored
 * gross price. The discount replaces any promotion on that order. The reason
 * selection is already resolved by the caller; this module records it and
 * appends the audit entry in the same transaction.
 */

import { type ClientSession, Types } from "mongoose";

import { appendAuditEntry } from "../audit/appendAuditEntry.ts";
import {
  AUDIT_ACT_KINDS,
  AUDIT_ACTOR_KINDS,
  AUDIT_TARGET_KINDS,
} from "../audit/auditCatalogue.ts";
import Order from "../models/order.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";

export interface ApplyManualDiscountParams {
  orderId: string;
  actorUserId: string;
  discountPercentage: number;
  reasonCode: string;
  reasonNote?: string;
  session: ClientSession;
}

export type ApplyManualDiscountResult =
  | { ok: true; discountPercentage: number; orderNetPrice: number }
  | { ok: false; reason: "not_found" | "not_open" | "audit_failed" };

interface PricedOrder {
  _id: Types.ObjectId;
  businessId: Types.ObjectId;
  billingStatus?: string;
  orderGrossPrice: number;
  orderNetPrice: number;
  discountPercentage?: number;
}

/** Net price after a percentage taken off the gross price, never below zero. */
function manualDiscountNetPrice(
  orderGrossPrice: number,
  discountPercentage: number,
): number {
  return Math.max(
    orderGrossPrice - (orderGrossPrice * discountPercentage) / 100,
    0,
  );
}

export async function applyManualDiscount(
  params: ApplyManualDiscountParams,
): Promise<ApplyManualDiscountResult> {
  const order = (await Order.findOne(
    withSoftDeleteFilter({ _id: params.orderId }),
  )
    .select(
      "businessId billingStatus orderGrossPrice orderNetPrice discountPercentage",
    )
    .session(params.session)
    .lean()) as PricedOrder | null;

  if (!order) {
    return { ok: false, reason: "not_found" };
  }

  if (order.billingStatus !== "Open") {
    return { ok: false, reason: "not_open" };
  }

  const orderNetPrice = manualDiscountNetPrice(
    order.orderGrossPrice,
    params.discountPercentage,
  );
  const recorded =
    params.reasonNote === undefined
      ? {
          set: { billingReasonCode: params.reasonCode },
          unsetNote: true,
          audit: { reasonCode: params.reasonCode },
        }
      : {
          set: {
            billingReasonCode: params.reasonCode,
            billingReasonNote: params.reasonNote,
          },
          unsetNote: false,
          audit: {
            reasonCode: params.reasonCode,
            reasonNote: params.reasonNote,
          },
        };

  const updated = await Order.updateOne(
    withSoftDeleteFilter({ _id: order._id, billingStatus: "Open" }),
    {
      $set: {
        discountPercentage: params.discountPercentage,
        orderNetPrice,
        ...recorded.set,
      },
      $unset: {
        promotionApplyed: "",
        ...(recorded.unsetNote ? { billingReasonNote: "" } : {}),
      },
    },
    { session: params.session },
  );

  if (updated.matchedCount !== 1) {
    return { ok: false, reason: "not_open" };
  }

  const appended = await appendAuditEntry({
    actor: { kind: AUDIT_ACTOR_KINDS.USER, id: params.actorUserId },
    actKind: AUDIT_ACT_KINDS.ORDER_MANUAL_DISCOUNT,
    target: { kind: AUDIT_TARGET_KINDS.ORDER, id: order._id },
    businessId: order.businessId,
    occurredAt: new Date(),
    payload: {
      ...recorded.audit,
      discountPercentageBefore: order.discountPercentage ?? null,
      discountPercentageAfter: params.discountPercentage,
      orderNetPriceBefore: order.orderNetPrice,
      orderNetPriceAfter: orderNetPrice,
    },
    session: params.session,
  });

  if (!appended.success) {
    return { ok: false, reason: "audit_failed" };
  }

  return {
    ok: true,
    discountPercentage: params.discountPercentage,
    orderNetPrice,
  };
}
