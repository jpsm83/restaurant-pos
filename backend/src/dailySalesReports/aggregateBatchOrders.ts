/**
 * Batch-form order resolution and aggregation, shared by the employee and
 * delivery daily-report reconcilers.
 *
 * A sent order always belongs to exactly one batch; a draft sits in no batch
 * and moves no stock. The final billing states are already settled elsewhere:
 * void and invitation keep the line and record it against their own buckets,
 * and cancel hard-deletes the line, so a cancelled order never reaches this
 * query. Only Paid, Void, and Invitation therefore move a line into a bucket.
 */

import { Types } from "mongoose";
import type {
  IActorDailySalesReport,
  IGoodsReduced,
} from "restaurant-pos-packages/interfaces/IDailySalesReport";
import type { IPaymentMethod } from "restaurant-pos-packages/interfaces/IPaymentMethod";

import BusinessGood from "../models/businessGood.ts";
import Order from "../models/order.ts";
import { mergeGoods, mergePaymentMethods, toNumber } from "./reconciliationCore.ts";

export interface PopulatedBusinessGood {
  _id: Types.ObjectId;
  sellingPrice?: number;
  costPrice?: number;
}

export interface OrderForReport {
  paymentMethod?: IPaymentMethod[];
  billingStatus?: string;
  orderGrossPrice?: number;
  orderNetPrice?: number;
  orderTips?: number;
  orderCostPrice?: number;
  businessGoodId?: Types.ObjectId | PopulatedBusinessGood;
  addOns?: (Types.ObjectId | PopulatedBusinessGood)[];
}

export interface SalesInstanceForReport {
  _id: Types.ObjectId;
  salesInstanceStatus?: string;
  guests?: number;
}

type GoodsBucket = "soldGoods" | "voidedGoods" | "invitedGoods";

// The billing states that move a line into a goods bucket. "Cancel" and "Open"
// are deliberately absent: a cancelled order is hard-deleted and never reaches
// the batch query, and an open order is still a draft.
const GOODS_BUCKET_BY_BILLING: Record<string, GoodsBucket> = {
  Paid: "soldGoods",
  Void: "voidedGoods",
  Invitation: "invitedGoods",
};

/** An actor report row with every aggregate field seeded to its zero value. */
export const emptyActorReport = (userId: Types.ObjectId): IActorDailySalesReport => ({
  userId,
  hasOpenSalesInstances: false,
  employeePaymentMethods: [],
  totalSalesBeforeAdjustments: 0,
  totalNetPaidAmount: 0,
  totalTipsReceived: 0,
  totalCostOfGoodsSold: 0,
  totalCustomersServed: 0,
  averageCustomerExpenditure: 0,
  soldGoods: [],
  voidedGoods: [],
  invitedGoods: [],
});

/** Resolve every batch-committed order under the given sales instances. */
export const resolveBatchOrders = async (
  salesInstanceIds: Types.ObjectId[],
): Promise<OrderForReport[]> => {
  if (salesInstanceIds.length === 0) return [];

  return (await Order.find({
    salesInstanceId: { $in: salesInstanceIds },
    batchId: { $exists: true, $ne: null },
  })
    .populate([
      {
        path: "businessGoodId",
        model: BusinessGood,
        populate: {
          path: "setMenuIds",
          select: "_id name mainCategory subCategory",
        },
        select: "_id name mainCategory subCategory sellingPrice costPrice",
      },
      {
        path: "addOns",
        model: BusinessGood,
        populate: {
          path: "setMenuIds",
          select: "_id name mainCategory subCategory",
        },
        select: "_id name mainCategory subCategory sellingPrice costPrice",
      },
    ])
    .select(
      "createdByUserId createdAsRole paymentMethod billingStatus orderGrossPrice orderNetPrice orderTips orderCostPrice businessGoodId addOns",
    )
    .lean()) as OrderForReport[];
};

/** Fold sales instances into the report's open/guests fields. */
export const applyInstancesToReport = (
  report: IActorDailySalesReport,
  instances: SalesInstanceForReport[],
): void => {
  for (const instance of instances) {
    if (instance.salesInstanceStatus !== "Closed") {
      report.hasOpenSalesInstances = true;
    }
    report.totalCustomersServed =
      toNumber(report.totalCustomersServed) + toNumber(instance.guests);
  }
};

/**
 * Fold batch-committed orders into the report's money and goods fields.
 *
 * Each order line (the main good and every add-on) contributes one goods entry
 * priced at its menu selling/cost price, bucketed by billing status.
 */
export const applyOrdersToReport = (
  report: IActorDailySalesReport,
  orders: OrderForReport[],
): void => {
  for (const order of orders) {
    report.employeePaymentMethods =
      mergePaymentMethods(report.employeePaymentMethods, order.paymentMethod) ??
      [];

    report.totalNetPaidAmount =
      toNumber(report.totalNetPaidAmount) + toNumber(order.orderNetPrice);
    report.totalTipsReceived =
      toNumber(report.totalTipsReceived) + toNumber(order.orderTips);
    report.totalSalesBeforeAdjustments =
      toNumber(report.totalSalesBeforeAdjustments) +
      toNumber(order.orderGrossPrice);
    report.totalCostOfGoodsSold =
      toNumber(report.totalCostOfGoodsSold) + toNumber(order.orderCostPrice);

    const bucket = GOODS_BUCKET_BY_BILLING[order.billingStatus ?? ""];
    if (!bucket) continue;

    const goodsOnOrder: (Types.ObjectId | PopulatedBusinessGood)[] =
      order.businessGoodId
        ? [order.businessGoodId, ...(order.addOns ?? [])]
        : (order.addOns ?? []);

    for (const businessGood of goodsOnOrder) {
      const line = goodLine(businessGood);
      if (!line) continue;
      report[bucket] = mergeGoods(report[bucket], [line]) ?? [];
    }
  }
};

/** Derive the report's dependent fields once aggregation is done. */
export const finalizeActorReport = (report: IActorDailySalesReport): void => {
  if (toNumber(report.totalCustomersServed) > 0) {
    report.averageCustomerExpenditure =
      toNumber(report.totalSalesBeforeAdjustments) /
      toNumber(report.totalCustomersServed);
  }
  report.totalVoidValue = (report.voidedGoods ?? []).reduce(
    (acc, curr) => acc + toNumber(curr.totalPrice),
    0,
  );
  report.totalInvitedValue = (report.invitedGoods ?? []).reduce(
    (acc, curr) => acc + toNumber(curr.totalPrice),
    0,
  );
};

const goodLine = (
  businessGood: Types.ObjectId | PopulatedBusinessGood,
): IGoodsReduced | null => {
  if (!businessGood) return null;

  const populated =
    typeof businessGood === "object" &&
    businessGood !== null &&
    "_id" in businessGood;

  return {
    businessGoodId: populated
      ? (businessGood as PopulatedBusinessGood)._id
      : (businessGood as Types.ObjectId),
    quantity: 1,
    totalPrice: populated
      ? toNumber((businessGood as PopulatedBusinessGood).sellingPrice)
      : 0,
    totalCostPrice: populated
      ? toNumber((businessGood as PopulatedBusinessGood).costPrice)
      : 0,
  };
};
