/**
 * Bill balance derivation for a sales instance: what its chargeable lines owe
 * minus what recorded payments have settled. Void and invitation lines stay on
 * the bill but are uncharged. Only committed (batched) orders are billable;
 * drafts are not.
 */
import type { ClientSession, Types } from "mongoose";
import Order from "../models/order.ts";
import Payment from "../models/payment.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";

const UNCHARGED_BILLING_STATUSES = new Set(["Void", "Invitation"]);

/** Round a money amount to the currency's two-decimal minor unit. */
export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export interface BillLineForBalance {
  billingStatus?: string;
  orderNetPrice?: number;
}

/** Sum of final prices of the chargeable bill lines. */
export function billTotalNetOwed(orders: readonly BillLineForBalance[]): number {
  const total = orders.reduce((sum, order) => {
    if (
      order.billingStatus &&
      UNCHARGED_BILLING_STATUSES.has(order.billingStatus)
    ) {
      return sum;
    }
    return sum + (order.orderNetPrice ?? 0);
  }, 0);
  return roundMoney(total);
}

/**
 * What remains owed on a bill: total net owed minus settled, never negative.
 * The instance closes when this reaches zero (covered or surpassed).
 */
export function outstandingBalance(
  totalNetOwed: number,
  totalSettled: number,
): number {
  return roundMoney(Math.max(0, totalNetOwed - totalSettled));
}

export interface BillBalance {
  totalNetOwed: number;
  totalSettled: number;
  outstandingBalance: number;
}

/** Read one sales instance's bill balance, optionally inside a transaction. */
export async function readBillBalance(
  salesInstanceId: Types.ObjectId,
  session?: ClientSession,
): Promise<BillBalance> {
  let orderQuery = Order.find(
    withSoftDeleteFilter({
      salesInstanceId,
      batchId: { $exists: true, $ne: null },
    }),
  ).select("billingStatus orderNetPrice");
  let paymentQuery = Payment.find(
    withSoftDeleteFilter({ salesInstanceId }),
  ).select("amount");
  if (session) {
    orderQuery = orderQuery.session(session);
    paymentQuery = paymentQuery.session(session);
  }

  const [orders, payments] = await Promise.all([
    orderQuery.lean<BillLineForBalance[]>(),
    paymentQuery.lean<Array<{ amount?: number }>>(),
  ]);

  const totalNetOwed = billTotalNetOwed(orders);
  const totalSettled = roundMoney(
    payments.reduce((sum, payment) => sum + (payment.amount ?? 0), 0),
  );
  return {
    totalNetOwed,
    totalSettled,
    outstandingBalance: outstandingBalance(totalNetOwed, totalSettled),
  };
}
