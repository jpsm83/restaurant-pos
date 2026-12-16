/**
 * Bill balance derivation for a sales instance: what its chargeable lines owe
 * minus what recorded payments have settled. Void and invitation lines stay on
 * the bill but are uncharged. Only committed (batched) orders are billable;
 * drafts are not.
 *
 * Instances settled through the legacy per-order path (`Order.paymentMethod[]`
 * + closeOrders) have no Payment documents; their Paid lines stand as settled
 * so the bill read still reports a zero balance.
 */
import type { ClientSession, Types } from "mongoose";
import {
  currencyMinorUnitDigits,
  unchargedBillingStatusEnums,
} from "restaurant-pos-packages/enums";
import Order from "../models/order.ts";
import Payment from "../models/payment.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";

const UNCHARGED_BILLING_STATUSES = new Set<string>(unchargedBillingStatusEnums);

/** Round a money amount to the currency's minor unit (0 digits for JPY). */
export function roundToMinorUnit(value: number, currency: string): number {
  const factor = 10 ** currencyMinorUnitDigits(currency);
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/** Round a money amount to the currency's two-decimal minor unit. */
function roundMoney(value: number): number {
  return roundToMinorUnit(value, "");
}

interface BillLineForBalance {
  billingStatus?: string;
  orderNetPrice?: number;
}

/** Sum of final prices of the chargeable bill lines. */
function billTotalNetOwed(orders: readonly BillLineForBalance[]): number {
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

interface SettledPaymentAmount {
  amount?: number;
}

/** Sum of recorded payments' amounts, rounded to the minor unit. */
function totalSettledAmount(
  payments: readonly SettledPaymentAmount[],
): number {
  return roundMoney(
    payments.reduce((sum, payment) => sum + (payment.amount ?? 0), 0),
  );
}

/**
 * What the bill has settled: recorded Payment amounts when the instance has
 * any, otherwise the sum of its legacy Paid lines (old per-order path).
 */
function billTotalSettled(
  orders: readonly BillLineForBalance[],
  payments: readonly SettledPaymentAmount[],
): number {
  if (payments.length > 0) return totalSettledAmount(payments);
  const legacyPaid = orders.reduce(
    (sum, order) =>
      order.billingStatus === "Paid" ? sum + (order.orderNetPrice ?? 0) : sum,
    0,
  );
  return roundMoney(legacyPaid);
}

/**
 * What remains owed on a bill: total net owed minus settled, never negative.
 * The instance closes when this reaches zero (covered or surpassed).
 */
function outstandingBalance(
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

const EMPTY_BALANCE: BillBalance = {
  totalNetOwed: 0,
  totalSettled: 0,
  outstandingBalance: 0,
};

interface ScopedBillLine extends BillLineForBalance {
  salesInstanceId: Types.ObjectId;
}

interface ScopedPaymentAmount extends SettledPaymentAmount {
  salesInstanceId: Types.ObjectId;
}

/**
 * Read the bill balance for one or more sales instances, optionally inside a
 * transaction. Soft-deleted rows never count toward the balance.
 */
export async function readBillBalances(
  salesInstanceIds: readonly Types.ObjectId[],
  session?: ClientSession,
): Promise<Map<string, BillBalance>> {
  const balances = new Map<string, BillBalance>();
  for (const id of salesInstanceIds) {
    balances.set(String(id), EMPTY_BALANCE);
  }
  if (!salesInstanceIds.length) return balances;

  let orderQuery = Order.find(
    withSoftDeleteFilter({
      salesInstanceId: { $in: salesInstanceIds },
      batchId: { $exists: true, $ne: null },
    }),
  ).select("salesInstanceId billingStatus orderNetPrice");
  let paymentQuery = Payment.find(
    withSoftDeleteFilter({ salesInstanceId: { $in: salesInstanceIds } }),
  ).select("salesInstanceId amount");
  if (session) {
    orderQuery = orderQuery.session(session);
    paymentQuery = paymentQuery.session(session);
  }

  const [orders, payments] = await Promise.all([
    orderQuery.lean<ScopedBillLine[]>(),
    paymentQuery.lean<ScopedPaymentAmount[]>(),
  ]);

  const ordersByInstance = new Map<string, BillLineForBalance[]>();
  for (const order of orders) {
    const key = String(order.salesInstanceId);
    const list = ordersByInstance.get(key) ?? [];
    list.push(order);
    ordersByInstance.set(key, list);
  }
  const paymentsByInstance = new Map<string, SettledPaymentAmount[]>();
  for (const payment of payments) {
    const key = String(payment.salesInstanceId);
    const list = paymentsByInstance.get(key) ?? [];
    list.push(payment);
    paymentsByInstance.set(key, list);
  }

  for (const id of salesInstanceIds) {
    const key = String(id);
    const instanceOrders = ordersByInstance.get(key) ?? [];
    const instancePayments = paymentsByInstance.get(key) ?? [];
    const totalNetOwed = billTotalNetOwed(instanceOrders);
    const totalSettled = billTotalSettled(instanceOrders, instancePayments);
    balances.set(key, {
      totalNetOwed,
      totalSettled,
      outstandingBalance: outstandingBalance(totalNetOwed, totalSettled),
    });
  }

  return balances;
}

/** Read one sales instance's bill balance, optionally inside a transaction. */
export async function readBillBalance(
  salesInstanceId: Types.ObjectId,
  session?: ClientSession,
): Promise<BillBalance> {
  const balances = await readBillBalances([salesInstanceId], session);
  return balances.get(String(salesInstanceId)) ?? EMPTY_BALANCE;
}
