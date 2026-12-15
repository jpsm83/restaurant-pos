/**
 * Sitting order lookups read the Batch form.
 *
 * A sitting's orders are the orders of its batches. The legacy embedded
 * sales group is not read and is omitted from the response.
 */
import { Types } from "mongoose";
import type { BillingStatus, OrderStatus } from "restaurant-pos-packages/enums";
import type { IPaymentMethod } from "restaurant-pos-packages/interfaces/IPaymentMethod";
import Batch from "../models/batch.ts";
import BusinessGood from "../models/businessGood.ts";
import Order from "../models/order.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { BILL_ORDER_SELECT } from "./presentBillingReason.ts";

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

type SittingWithLegacyGroup = {
  _id?: Types.ObjectId;
  salesGroup?: Array<{ orderCode?: string; ordersIds?: Types.ObjectId[] }>;
};

/** Attach each sitting's batches and drop the legacy sales-group field. */
export async function attachSittingBatches<T extends SittingWithLegacyGroup>(
  sittings: T[],
  includeDeleted: boolean,
): Promise<Array<Omit<T, "salesGroup"> & { batches: SittingBatchView[] }>> {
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

  return sittings.map((sitting) => {
    const { salesGroup: _salesGroup, ...rest } = sitting;
    return {
      ...rest,
      batches: batchesBySitting.get(String(sitting._id)) ?? [],
    };
  });
}

/**
 * Identification code of the earliest batch that owns any of these orders,
 * plus the requested ids that sit on that batch.
 * Includes soft-deleted rows so a payment retry can still name the receipt.
 */
export async function batchReferenceForOrders(
  orderIds: ReadonlyArray<Types.ObjectId | string>,
): Promise<BatchOrderReference | undefined> {
  if (!orderIds.length) return undefined;

  const orders = await Order.find(
    withSoftDeleteFilter({ _id: { $in: orderIds } }, true),
  )
    .select("batchId")
    .lean<Array<{ _id: Types.ObjectId; batchId?: Types.ObjectId }>>();

  const orderIdsByBatch = new Map<string, string[]>();
  for (const order of orders) {
    if (!order.batchId) continue;
    const key = String(order.batchId);
    const list = orderIdsByBatch.get(key) ?? [];
    list.push(String(order._id));
    orderIdsByBatch.set(key, list);
  }
  if (orderIdsByBatch.size === 0) return undefined;

  const batch = await Batch.findOne(
    withSoftDeleteFilter({ _id: { $in: [...orderIdsByBatch.keys()] } }, true),
  )
    .select("identificationCode")
    .sort({ sentAt: 1, _id: 1 })
    .lean<{ _id: Types.ObjectId; identificationCode: string }>();
  if (!batch) return undefined;

  return {
    identificationCode: batch.identificationCode,
    orderIds: orderIdsByBatch.get(String(batch._id)) ?? [],
  };
}
