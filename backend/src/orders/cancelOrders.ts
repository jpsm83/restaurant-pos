/**
 * Cancel one sent order.
 *
 * The line leaves the bill and reporting, the stock the send moved is restored
 * exactly once, and the order is hard-deleted. A draft is not a cancellation.
 * A void or an invitation is a committed line, so cancelling it erases that
 * line too. No operational reason is required. A closed work day refuses the
 * change until that day is reopened.
 */

import { type ClientSession, Types } from "mongoose";
import type { OrderStatus } from "restaurant-pos-packages/enums";
import type { IPaymentMethod } from "restaurant-pos-packages/interfaces/IPaymentMethod";

import { removeOrderFromActorReport } from "../dailySalesReports/applyOrderFinalizationToActorReport.ts";
import { orderReportLines } from "../dailySalesReports/orderReportLines.ts";
import { isIncrementalEngineEnabledForBusiness } from "../dailySalesReports/rolloutControls.ts";
import updateDynamicCountSupplierGood from "../inventories/updateDynamicCountSupplierGood.ts";
import Order from "../models/order.ts";
import SalesInstance from "../models/salesInstance.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { markBillEdited, resolveBillEditWindow } from "./billEditWindow.ts";
import { isDraft } from "./orderLifecycle.ts";

export interface CancelSentOrderParams {
  orderId: Types.ObjectId | string;
  session: ClientSession;
}

export type CancelSentOrderResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        | "not_found"
        | "not_sent"
        | "day_closed"
        | "stock_failed"
        | "report_failed";
      detail?: string;
    };

interface SentOrderRow {
  _id: Types.ObjectId;
  businessId: Types.ObjectId;
  salesInstanceId: Types.ObjectId;
  businessGoodId: Types.ObjectId;
  addOns?: Types.ObjectId[];
  billingStatus?: string;
  orderStatus?: OrderStatus;
  dailyReferenceNumber: number;
  orderGrossPrice?: number;
  orderNetPrice?: number;
  orderCostPrice?: number;
  orderTips?: number;
  paymentMethod?: IPaymentMethod[];
  createdByUserId?: Types.ObjectId;
  billingReasonCode?: string;
}

const REPORTED_BILLING = ["Paid", "Void", "Invitation"] as const;

type ReportedBilling = (typeof REPORTED_BILLING)[number];

const isReportedBilling = (
  status: string | undefined,
): status is ReportedBilling =>
  REPORTED_BILLING.some((reported) => reported === status);

const cancelSentOrder = async (
  params: CancelSentOrderParams,
): Promise<CancelSentOrderResult> => {
  const order = (await Order.findOne(withSoftDeleteFilter({ _id: params.orderId }))
    .select(
      "businessId salesInstanceId businessGoodId addOns billingStatus orderStatus dailyReferenceNumber orderGrossPrice orderNetPrice orderCostPrice orderTips paymentMethod createdByUserId +billingReasonCode",
    )
    .session(params.session)
    .lean()) as SentOrderRow | null;

  if (!order) {
    return { ok: false, reason: "not_found" };
  }

  if (isDraft(order.orderStatus)) {
    return { ok: false, reason: "not_sent" };
  }

  const window = await resolveBillEditWindow({
    businessId: order.businessId,
    dailyReferenceNumber: order.dailyReferenceNumber,
    session: params.session,
  });
  if (window === "closed") {
    return { ok: false, reason: "day_closed" };
  }

  const goodsIds = [order.businessGoodId, ...(order.addOns ?? [])];
  const stockResult = await updateDynamicCountSupplierGood(
    goodsIds,
    "add",
    params.session,
  );
  if (stockResult !== true) {
    return { ok: false, reason: "stock_failed", detail: stockResult };
  }

  if (
    isReportedBilling(order.billingStatus) &&
    isIncrementalEngineEnabledForBusiness(order.businessId)
  ) {
    const reversed = await reversePaidPosting(order, params.session);
    if (!reversed.ok) {
      return { ok: false, reason: "report_failed", detail: reversed.detail };
    }
  }

  await SalesInstance.updateOne(
    { _id: order.salesInstanceId, "salesGroup.ordersIds": order._id },
    { $pull: { "salesGroup.$.ordersIds": order._id } },
    { session: params.session },
  );
  await SalesInstance.updateOne(
    { _id: order.salesInstanceId },
    { $pull: { salesGroup: { ordersIds: { $size: 0 } } } },
    { session: params.session },
  );

  if (window === "reopened") {
    const marked = await markBillEdited({
      businessId: order.businessId,
      salesInstanceId: order.salesInstanceId,
      dailyReferenceNumber: order.dailyReferenceNumber,
      session: params.session,
    });
    if (!marked) {
      return {
        ok: false,
        reason: "report_failed",
        detail: "Bill edited flag was not recorded",
      };
    }
  }

  const deleted = await Order.deleteOne({ _id: order._id }).session(params.session);
  if (deleted.deletedCount !== 1) {
    return { ok: false, reason: "not_found" };
  }

  return { ok: true };
};

/** Drop a settled line from the actor report. A missing report has nothing to drop. */
async function reversePaidPosting(
  order: SentOrderRow,
  session: ClientSession,
): Promise<{ ok: true } | { ok: false; detail: string }> {
  const salesInstance = (await SalesInstance.findById(order.salesInstanceId)
    .select("salesPointId")
    .session(session)
    .lean()) as { salesPointId?: Types.ObjectId } | null;
  if (!salesInstance?.salesPointId) {
    return { ok: false, detail: "Sales instance is missing" };
  }

  const reversed = await removeOrderFromActorReport({
    businessId: order.businessId,
    dailyReferenceNumber: order.dailyReferenceNumber,
    billingStatus: order.billingStatus as ReportedBilling,
    reasonCode: order.billingReasonCode,
    order: {
      orderGrossPrice: order.orderGrossPrice,
      orderNetPrice: order.orderNetPrice,
      orderTips: order.orderTips,
      orderCostPrice: order.orderCostPrice,
      paymentMethod: order.paymentMethod,
      goods: orderReportLines(order, true),
    },
    attribution: {
      userId: order.createdByUserId as Types.ObjectId,
      salesPointId: salesInstance.salesPointId,
    },
    session,
  });

  if (!reversed.applied && reversed.reason !== "Daily report not found.") {
    return { ok: false, detail: reversed.reason ?? "Report was not updated" };
  }
  return { ok: true };
}

export default cancelSentOrder;
