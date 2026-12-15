/**
 * Void or invite one sent, still-open order.
 *
 * The line stays on the bill with its prices and kitchen comment. Billing
 * status flags it uncharged, and the daily report keeps the value. Stock is
 * not moved. The caller has already resolved the operational reason.
 */

import { type ClientSession, Types } from "mongoose";
import type { OrderStatus } from "restaurant-pos-packages/enums";

import { appendAuditEntry } from "../audit/appendAuditEntry.ts";
import {
  AUDIT_ACT_KINDS,
  AUDIT_ACTOR_KINDS,
  AUDIT_TARGET_KINDS,
} from "../audit/auditCatalogue.ts";
import {
  billChangeRefusal,
  recordReopenedBillEdit,
  resolveBillEditWindow,
} from "./billEditWindow.ts";
import { billingReasonWrite } from "./billingReasonWrite.ts";
import finalizeOrdersBillingStatus from "./finalizeOrdersBillingStatus.ts";
import { isDraft } from "./orderLifecycle.ts";
import Order from "../models/order.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";

export type VoidOrInviteStatus = "Void" | "Invitation";

export interface VoidOrInviteSentOrderParams {
  orderId: string;
  actorUserId: string;
  finalStatus: VoidOrInviteStatus;
  reasonCode: string;
  reasonNote?: string;
  session: ClientSession;
}

export type VoidOrInviteSentOrderResult =
  | { ok: true; billingStatus: VoidOrInviteStatus }
  | {
      ok: false;
      reason:
        | "not_found"
        | "not_sent"
        | "not_chargeable"
        | "day_closed"
        | "settled"
        | "finalize_failed"
        | "audit_failed";
      detail?: string;
    };

const ACT_KIND = {
  Void: AUDIT_ACT_KINDS.ORDER_VOIDED,
  Invitation: AUDIT_ACT_KINDS.ORDER_INVITED,
} as const;

interface SentOrderRow {
  _id: Types.ObjectId;
  businessId: Types.ObjectId;
  salesInstanceId: Types.ObjectId;
  billingStatus?: string;
  orderStatus?: OrderStatus;
  dailyReferenceNumber: number;
}

export async function voidOrInviteSentOrder(
  params: VoidOrInviteSentOrderParams,
): Promise<VoidOrInviteSentOrderResult> {
  const order = (await Order.findOne(withSoftDeleteFilter({ _id: params.orderId }))
    .select(
      "businessId salesInstanceId billingStatus orderStatus dailyReferenceNumber",
    )
    .session(params.session)
    .lean()) as SentOrderRow | null;

  if (!order) {
    return { ok: false, reason: "not_found" };
  }

  if (isDraft(order.orderStatus)) {
    return { ok: false, reason: "not_sent" };
  }

  if (order.billingStatus !== "Open" && order.billingStatus !== "Paid") {
    return { ok: false, reason: "not_chargeable" };
  }

  const window = await resolveBillEditWindow({
    businessId: order.businessId,
    dailyReferenceNumber: order.dailyReferenceNumber,
    session: params.session,
  });
  const refusal = billChangeRefusal({
    window,
    billingStatus: order.billingStatus,
    paidRecovery: true,
  });
  if (refusal) {
    return { ok: false, reason: refusal };
  }

  const finalized = await finalizeOrdersBillingStatus(
    [order._id],
    order.salesInstanceId,
    params.finalStatus,
    { code: params.reasonCode, note: params.reasonNote },
    params.session,
  );
  if (!finalized.ok) {
    if (finalized.reason === "not_chargeable") {
      return { ok: false, reason: "not_chargeable" };
    }
    return {
      ok: false,
      reason: "finalize_failed",
      detail: finalized.detail ?? finalized.reason,
    };
  }

  const recorded = billingReasonWrite({
    code: params.reasonCode,
    note: params.reasonNote,
  });
  const appended = await appendAuditEntry({
    actor: { kind: AUDIT_ACTOR_KINDS.USER, id: params.actorUserId },
    actKind: ACT_KIND[params.finalStatus],
    target: { kind: AUDIT_TARGET_KINDS.ORDER, id: order._id },
    businessId: order.businessId,
    occurredAt: new Date(),
    payload: recorded.audit,
    session: params.session,
  });
  if (!appended.success) {
    return { ok: false, reason: "audit_failed" };
  }

  const marked = await recordReopenedBillEdit({
    window,
    businessId: order.businessId,
    salesInstanceId: order.salesInstanceId,
    dailyReferenceNumber: order.dailyReferenceNumber,
    session: params.session,
  });
  if (!marked) {
    return {
      ok: false,
      reason: "finalize_failed",
      detail: "Bill edited flag was not recorded",
    };
  }

  return { ok: true, billingStatus: params.finalStatus };
}
