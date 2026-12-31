/**
 * Cancel one sent order.
 *
 * The line leaves the bill and reporting, the stock the send moved is restored
 * exactly once, and the order is hard-deleted. A draft is not a cancellation.
 * A void or an invitation is a committed line, so cancelling it erases that
 * line too. No operational reason is required. A closed work day refuses the
 * change until that day is reopened. A paid line stays final until then too.
 */

import { type ClientSession, Types } from "mongoose";
import type { OrderStatus } from "restaurant-pos-packages/enums";

import { refreshDailySalesReport } from "../dailySalesReports/refreshDailySalesReport.ts";
import updateDynamicCountSupplierGood from "../inventories/updateDynamicCountSupplierGood.ts";
import Order from "../models/order.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import {
  billChangeRefusal,
  recordReopenedBillEdit,
  resolveBillEditWindow,
} from "./billEditWindow.ts";
import { lineGoodIds } from "./lineGoodIds.ts";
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
        | "settled"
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
}

const cancelSentOrder = async (
  params: CancelSentOrderParams,
): Promise<CancelSentOrderResult> => {
  const order = (await Order.findOne(withSoftDeleteFilter({ _id: params.orderId }))
    .select(
      "businessId salesInstanceId businessGoodId addOns billingStatus orderStatus dailyReferenceNumber",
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
  const refusal = billChangeRefusal({
    window,
    billingStatus: order.billingStatus,
    paidRecovery: true,
  });
  if (refusal) {
    return { ok: false, reason: refusal };
  }

  const goodsIds = lineGoodIds(order);
  const stockResult = await updateDynamicCountSupplierGood(
    goodsIds,
    "add",
    params.session,
  );
  if (stockResult !== true) {
    return { ok: false, reason: "stock_failed", detail: stockResult };
  }

  const deleted = await Order.deleteOne({ _id: order._id }).session(params.session);
  if (deleted.deletedCount !== 1) {
    return { ok: false, reason: "not_found" };
  }

  await refreshDailySalesReport({
    businessId: order.businessId,
    dailyReferenceNumber: order.dailyReferenceNumber,
    session: params.session,
  });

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
      reason: "report_failed",
      detail: "Bill edited flag was not recorded",
    };
  }

  return { ok: true };
};

export default cancelSentOrder;
