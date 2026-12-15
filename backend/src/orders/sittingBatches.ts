/**
 * Sitting order lookups read the Batch form.
 *
 * A sitting's orders are the orders of its batches. The legacy embedded
 * sales group is not read and is omitted from the response.
 */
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

export interface SittingBatchOrder {
  billingReasonCode?: string;
  billingReasonNote?: string;
}

export interface SittingBatchView {
  identificationCode: string;
  orders: SittingBatchOrder[];
}

type SittingWithLegacyGroup = {
  _id?: unknown;
  salesGroup?: unknown;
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
        .lean()
    : [];

  const ordersByBatch = new Map<string, SittingBatchOrder[]>();
  for (const order of orders) {
    const key = String((order as { batchId?: unknown }).batchId);
    const list = ordersByBatch.get(key) ?? [];
    list.push(order as SittingBatchOrder);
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
 * Identification code of the batch that owns these orders.
 * Includes soft-deleted rows so a payment retry can still name the receipt.
 */
export async function identificationCodeForOrders(
  orderIds: unknown[],
): Promise<string | undefined> {
  if (!orderIds.length) return undefined;

  const orders = await Order.find(
    withSoftDeleteFilter({ _id: { $in: orderIds } }, true),
  )
    .select("batchId")
    .lean();

  const batchIds = [
    ...new Set(
      orders
        .map((order) => (order as { batchId?: unknown }).batchId)
        .filter((id) => id != null)
        .map((id) => String(id)),
    ),
  ];
  if (!batchIds.length) return undefined;

  const batch = await Batch.findOne(
    withSoftDeleteFilter({ _id: { $in: batchIds } }, true),
  )
    .select("identificationCode")
    .sort({ sentAt: 1, _id: 1 })
    .lean();

  return batch?.identificationCode;
}
