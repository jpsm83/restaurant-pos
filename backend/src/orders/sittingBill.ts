/**
 * Sitting bill view: batches, recorded payments and balance attach to a
 * sales instance read.
 *
 * A sitting's orders are the orders of its batches. The legacy embedded
 * sales group is not read and is omitted from the response.
 */
import type { ClientSession } from "mongoose";
import { Types } from "mongoose";
import type { BillingStatus, OrderStatus } from "restaurant-pos-packages/enums";
import type { IPaymentMethod } from "restaurant-pos-packages/interfaces/IPaymentMethod";
import Batch from "../models/batch.ts";
import BusinessGood from "../models/businessGood.ts";
import Order from "../models/order.ts";
import Payment from "../models/payment.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { BILL_ORDER_SELECT } from "./presentBillingReason.ts";
import { readBillBalances } from "../payments/billBalance.ts";
import type { IPayment } from "restaurant-pos-packages/interfaces/IPayment";

const orderPopulate = [
  {
    path: "businessGoodId",
    select: "name mainCategory subCategory allergens sellingPrice",
    model: BusinessGood,
  },
  {
    path: "addOns",
    select: "name mainCategory subCategory allergens sellingPrice",
    model: BusinessGood,
  },
];

/** Good fields the sitting query populates onto a bill line. */
export interface SittingBatchGood {
  _id: Types.ObjectId;
  name: string;
  mainCategory?: string;
  subCategory?: string;
  allergens?: string[];
  sellingPrice?: number;
}

/** Bill line attached to a sitting batch. Goods may be populated or still ids. */
export interface SittingBatchOrder {
  _id: Types.ObjectId;
  batchId?: Types.ObjectId;
  billingStatus?: BillingStatus;
  orderStatus?: OrderStatus;
  orderGrossPrice?: number;
  orderNetPrice?: number;
  orderTaxAmount?: number;
  orderTipTaxAmount?: number;
  paymentMethod?: IPaymentMethod[];
  allergens?: string[];
  promotionApplyed?: string;
  discountPercentage?: number;
  createdAt?: Date;
  businessGoodId?: Types.ObjectId | SittingBatchGood;
  addOns?: Array<Types.ObjectId | SittingBatchGood>;
  billingReasonCode?: string;
  billingReasonNote?: string;
}

/** The batch a set of orders belongs to, and the ids from that set on the batch. */
export interface BatchOrderReference {
  identificationCode: string;
  orderIds: string[];
}

export interface SittingBatchView {
  identificationCode: string;
  orders: SittingBatchOrder[];
}

/** A recorded settlement payment attached to a sitting's bill. */
export type SittingPayment = IPayment & {
  _id: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
};

/** The bill view attached to every sitting: its batches, payments and balance. */
export interface SittingBillView {
  batches: SittingBatchView[];
  payments: SittingPayment[];
  totalNetOwed: number;
  totalSettled: number;
  outstandingBalance: number;
}

/** Attach each sitting's batches, recorded payments, and bill balance. */
export async function attachSittingBill<T extends { _id?: Types.ObjectId }>(
  sittings: T[],
  includeDeleted: boolean,
): Promise<Array<T & SittingBillView>> {
  const sittingIds = sittings
    .map((sitting) => sitting._id)
    .filter((id) => id != null);

  const batches = sittingIds.length
    ? await Batch.find(
        withSoftDeleteFilter(
          { salesInstanceId: { $in: sittingIds } },
          includeDeleted,
        ),
      )
        .select("identificationCode salesInstanceId sentAt")
        .sort({ sentAt: 1, _id: 1 })
        .lean()
    : [];

  const batchIds = batches.map((batch) => batch._id);
  const orders = batchIds.length
    ? await Order.find(
        withSoftDeleteFilter({ batchId: { $in: batchIds } }, includeDeleted),
      )
        .select(`${BILL_ORDER_SELECT} batchId`)
        .populate(orderPopulate)
        .lean<SittingBatchOrder[]>()
    : [];

  const ordersByBatch = new Map<string, SittingBatchOrder[]>();
  for (const order of orders) {
    const key = String(order.batchId);
    const list = ordersByBatch.get(key) ?? [];
    list.push(order);
    ordersByBatch.set(key, list);
  }

  const batchesBySitting = new Map<string, SittingBatchView[]>();
  for (const batch of batches) {
    const key = String(batch.salesInstanceId);
    const list = batchesBySitting.get(key) ?? [];
    list.push({
      identificationCode: batch.identificationCode,
      orders: ordersByBatch.get(String(batch._id)) ?? [],
    });
    batchesBySitting.set(key, list);
  }

  const payments = sittingIds.length
    ? await Payment.find(
        withSoftDeleteFilter(
          { salesInstanceId: { $in: sittingIds } },
          includeDeleted,
        ),
      )
        .select(
          "businessId salesInstanceId paymentMethodType methodBranch amount tipAmount tipTaxAmount takenByUserId takenByCapacity takenAt status createdAt updatedAt",
        )
        .sort({ takenAt: 1, _id: 1 })
        .lean<SittingPayment[]>()
    : [];

  const paymentsBySitting = new Map<string, SittingPayment[]>();
  for (const payment of payments) {
    const key = String(payment.salesInstanceId);
    const list = paymentsBySitting.get(key) ?? [];
    list.push(payment);
    paymentsBySitting.set(key, list);
  }

  const balances = await readBillBalances(sittingIds);

  return sittings.map((sitting) => {
    // Lean reads still return a salesGroup stored before the field was removed.
    const { salesGroup: _retiredSalesGroup, ...rest } = sitting as T & {
      salesGroup?: unknown;
    };
    const batches = batchesBySitting.get(String(sitting._id)) ?? [];
    const sittingPayments = paymentsBySitting.get(String(sitting._id)) ?? [];
    const balance = balances.get(String(sitting._id)) ?? {
      totalNetOwed: 0,
      totalSettled: 0,
      outstandingBalance: 0,
    };
    return {
      ...rest,
      batches,
      payments: sittingPayments,
      totalNetOwed: balance.totalNetOwed,
      totalSettled: balance.totalSettled,
      outstandingBalance: balance.outstandingBalance,
    };
  }) as Array<T & SittingBillView>;
}

/**
 * Identification code of the earliest batch that owns any of these orders,
 * plus the requested ids that sit on that batch.
 * Includes soft-deleted rows so a payment retry can still name the receipt.
 */
export async function batchReferenceForOrders(
  orderIds: ReadonlyArray<Types.ObjectId | string>,
  session?: ClientSession,
): Promise<BatchOrderReference | undefined> {
  if (!orderIds.length) return undefined;

  const orderQuery = Order.find(
    withSoftDeleteFilter({ _id: { $in: orderIds } }, true),
  )
    .select("batchId")
    .lean<Array<{ _id: Types.ObjectId; batchId?: Types.ObjectId }>>();
  const orders = await (session ? orderQuery.session(session) : orderQuery);

  const orderIdsByBatch = new Map<string, string[]>();
  for (const order of orders) {
    if (!order.batchId) continue;
    const key = String(order.batchId);
    const list = orderIdsByBatch.get(key) ?? [];
    list.push(String(order._id));
    orderIdsByBatch.set(key, list);
  }
  if (orderIdsByBatch.size === 0) return undefined;

  const batchQuery = Batch.findOne(
    withSoftDeleteFilter({ _id: { $in: [...orderIdsByBatch.keys()] } }, true),
  )
    .select("identificationCode")
    .sort({ sentAt: 1, _id: 1 })
    .lean<{ _id: Types.ObjectId; identificationCode: string }>();
  const batch = await (session ? batchQuery.session(session) : batchQuery);
  if (!batch) return undefined;

  return {
    identificationCode: batch.identificationCode,
    orderIds: orderIdsByBatch.get(String(batch._id)) ?? [],
  };
}
