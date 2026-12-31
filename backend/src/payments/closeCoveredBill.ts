/**
 * The covered-bill close tail shared by the two closing paths: a payment
 * that covers the outstanding balance (`recordPayment`) and the zero-owed
 * close act (`closeZeroOwedBill`). Closing stamps the instance Closed with
 * the closing actor and moment, settles every chargeable committed line as
 * Paid with the tax drawn out of its final price at the rates reading now,
 * zeroes the tax on void/invitation lines, and completes a linked
 * reservation. Payment is recorded against the bill, so no per-order
 * payment allocation is written.
 */
import type { ClientSession, Types } from "mongoose";
import { unchargedBillingStatusEnums } from "restaurant-pos-packages/enums";
import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";
import { issueReceiptDocuments } from "../documents/issueReceipt.ts";
import { refreshDailySalesReport } from "../dailySalesReports/refreshDailySalesReport.ts";
import Order from "../models/order.ts";
import Reservation from "../models/reservation.ts";
import SalesInstance from "../models/salesInstance.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import {
  orderTaxBreakdownsForSettlement,
  type OrderLineForTax,
  type SettlementTaxContext,
} from "./settlementTax.ts";

export interface CoveredBillTab {
  _id: Types.ObjectId | string;
  businessId: Types.ObjectId;
  salesPointId?: Types.ObjectId;
  dailyReferenceNumber?: number;
  workDay?: string;
  reservationId?: Types.ObjectId | string;
  billNumber?: number;
  billRequestedAt?: Date;
}

export interface CloseCoveredBillParams {
  instance: CoveredBillTab;
  /** The employee performing the close; recorded as `closedByUserId`. */
  closedByUserId: Types.ObjectId;
  now: Date;
  session: ClientSession;
  taxContext: SettlementTaxContext;
}

export async function closeCoveredBill(
  params: CloseCoveredBillParams,
): Promise<{
  receiptNumber: number;
  receipt: ICustomerReceipt;
}> {
  const { instance, closedByUserId, now, session, taxContext } = params;

  const closed = await SalesInstance.updateOne(
    withSoftDeleteFilter({
      _id: instance._id,
      salesInstanceStatus: { $ne: "Closed" },
    }),
    {
      $set: {
        salesInstanceStatus: "Closed",
        closedAt: now,
        closedByUserId,
      },
    },
    { session },
  );

  if (closed.modifiedCount !== 1) {
    throw new Error("Failed to close sales instance!");
  }

  // Every chargeable committed line is settled with the bill, recording
  // the tax drawn out of its final price at the rates reading now.
  const notChargeable = [...unchargedBillingStatusEnums, "Paid"];
  const chargeableLines = await Order.find(
    withSoftDeleteFilter({
      salesInstanceId: instance._id,
      batchId: { $exists: true, $ne: null },
      billingStatus: { $nin: notChargeable },
    }),
  )
    .select("_id businessGoodId orderNetPrice billingStatus components")
    .session(session)
    .lean<OrderLineForTax[]>();

  if (chargeableLines.length > 0) {
    const taxByOrderId = await orderTaxBreakdownsForSettlement(
      chargeableLines,
      taxContext,
      session,
    );
    const settledLines = await Order.bulkWrite(
      chargeableLines.map((line) => {
        const breakdown = taxByOrderId.get(String(line._id));
        return {
          updateOne: {
            filter: withSoftDeleteFilter({
              _id: line._id,
              billingStatus: { $nin: notChargeable },
            }),
            update: {
              $set: {
                billingStatus: "Paid",
                orderTaxAmount: breakdown?.totalTax ?? 0,
                orderTaxBreakdown: breakdown?.categories ?? [],
              },
            },
          },
        };
      }),
      { session },
    );
    if (settledLines.modifiedCount !== chargeableLines.length) {
      throw new Error("Failed to settle all orders!");
    }
  }

  // Void and invitation lines stay on the bill uncharged and untaxed.
  await Order.updateMany(
    withSoftDeleteFilter({
      salesInstanceId: instance._id,
      batchId: { $exists: true, $ne: null },
      billingStatus: { $in: [...unchargedBillingStatusEnums] },
    }),
    {
      $set: { orderTaxAmount: 0, orderTipTaxAmount: 0, orderTaxBreakdown: [] },
    },
    { session },
  );

  await completeLinkedReservation(instance, session);

  // The final line stamps (Paid + recorded tax) refresh the work-day projection
  // in the same transaction as the close.
  await refreshDailySalesReport({
    businessId: instance.businessId,
    workDay: instance.workDay,
    dailyReferenceNumber: instance.dailyReferenceNumber,
    session,
  });

  // Issue the immutable receipt (and final bill snapshot when one was
  // issued) in this same transaction: rollback consumes no number.
  const issued = await issueReceiptDocuments({
    instance: {
      _id: instance._id as Types.ObjectId,
      businessId: instance.businessId,
      salesPointId: instance.salesPointId,
      dailyReferenceNumber: instance.dailyReferenceNumber,
      billNumber: instance.billNumber ?? undefined,
      billRequestedAt: instance.billRequestedAt,
    },
    now,
    session,
  });
  return issued;
}

/**
 * Complete the tab's linked reservation once the tab settles. Shared with
 * the legacy `closeOrders` tail so both closing paths complete (and
 * neither completes a Cancelled/NoShow reservation) the same way.
 */
export async function completeLinkedReservation(
  instance: { _id: Types.ObjectId | string; reservationId?: Types.ObjectId | string },
  session: ClientSession,
): Promise<void> {
  const reservation = await Reservation.findOne({
    $or: [
      { salesInstanceId: instance._id },
      { _id: instance.reservationId },
    ],
  })
    .select("_id status")
    .session(session)
    .lean<{ _id: Types.ObjectId; status?: string } | null>();

  if (
    reservation &&
    reservation.status !== "Cancelled" &&
    reservation.status !== "NoShow"
  ) {
    await Reservation.updateOne(
      { _id: reservation._id },
      { $set: { status: "Completed" } },
      { session },
    );
  }
}
