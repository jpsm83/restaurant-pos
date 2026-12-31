/**
 * Send a chosen set of draft orders as one batch.
 *
 * The single transaction that commits a round of drafts: it verifies every
 * order is a draft on one open tab of one business (Occupied or Bill —
 * never Closed), independently recomputes the
 * price and cost and refuses a client/server mismatch, moves
 * stock exactly once, issues the batch's server-owned identification code, and
 * marks the orders `Sent` (immutable) with their matched price and cost frozen.
 *
 * Returns a typed refusal the route maps to the right problem status; genuine
 * failures throw and become `500`s, not `400`s.
 */
import { ClientSession, Types } from "mongoose";
import type {
  IOrder,
  IOrderComponent,
} from "restaurant-pos-packages/interfaces/IOrder";
import type { IBatch } from "restaurant-pos-packages/interfaces/IBatch";

import Batch from "../models/batch.ts";
import Order from "../models/order.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import updateDynamicCountSupplierGood from "../inventories/updateDynamicCountSupplierGood.ts";
import applyPromotionsToOrders from "../promotions/applyPromotions.ts";
import { type RandomSource } from "./identificationCode.ts";
import { issueUniqueIdentificationCode } from "./issueIdentificationCode.ts";
import { lockStaffTab } from "../salesInstances/lockStaffTab.ts";
import {
  FreezeOrderComponentsError,
  freezeOrderComponents,
} from "./freezeOrderComponents.ts";
import { lineGoodIds } from "./lineGoodIds.ts";
import orderPriceMatches from "./orderPriceMatches.ts";
import { recomputeOrderCosts } from "./recomputeOrderCost.ts";
import { resolveWorkDayAnchor } from "../dailySalesReports/workDay.ts";
import { openDailyReport } from "../dailySalesReports/openDailyReport.ts";
import { refreshDailySalesReport } from "../dailySalesReports/refreshDailySalesReport.ts";

export interface SendBatchParams {
  orderIds: Types.ObjectId[];
  businessId: Types.ObjectId;
  sentByUserId: Types.ObjectId;
  session: ClientSession;
  /** Injectable randomness for the identification code (deterministic tests). */
  random?: RandomSource;
  /** Injectable clock for the code date prefix and `sentAt` (deterministic tests). */
  now?: Date;
}

export type SendBatchResult =
  | { ok: true; batch: IBatch; orders: IOrder[] }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "not_draft" }
  | { ok: false; reason: "invalid"; detail: string };

type DraftLean = Pick<
  IOrder,
  | "businessId"
  | "salesInstanceId"
  | "orderStatus"
  | "orderGrossPrice"
  | "orderNetPrice"
  | "orderCostPrice"
  | "businessGoodId"
  | "addOns"
  | "promotionApplyed"
  | "discountPercentage"
> & { _id: Types.ObjectId };

const sendBatch = async (params: SendBatchParams): Promise<SendBatchResult> => {
  // One order, once: a repeated id is the same draft, not a second line.
  const orderIds = [...new Set(params.orderIds.map((id) => String(id)))].map(
    (id) => new Types.ObjectId(id),
  );

  const drafts = (await Order.find(
    withSoftDeleteFilter({ _id: { $in: orderIds } }),
  )
    .select(
      "businessId salesInstanceId orderStatus orderGrossPrice orderNetPrice orderCostPrice businessGoodId addOns promotionApplyed discountPercentage",
    )
    .session(params.session)
    .lean()) as unknown as DraftLean[];

  if (drafts.length !== orderIds.length) {
    return { ok: false, reason: "not_found" };
  }

  if (
    drafts.some(
      (order) => String(order.businessId) !== String(params.businessId),
    )
  ) {
    return {
      ok: false,
      reason: "invalid",
      detail: "All orders must belong to the same business",
    };
  }

  if (drafts.some((order) => order.orderStatus !== "Draft")) {
    return { ok: false, reason: "not_draft" };
  }

  const salesInstanceIds = new Set(
    drafts.map((order) => String(order.salesInstanceId)),
  );
  if (salesInstanceIds.size !== 1) {
    return {
      ok: false,
      reason: "invalid",
      detail: "All orders must be on the same tab",
    };
  }
  const salesInstanceId = new Types.ObjectId([...salesInstanceIds][0]);

  // A closed tab accepts no sends: orders may still be sent while the tab
  // is Occupied or Bill, but sending into Closed would strand committed,
  // stocked lines on a tab that can never be paid. Locking the tab also
  // serializes the send against a concurrent close/payment.
  const instance = await lockStaffTab({
    salesInstanceId,
    session: params.session,
    now: params.now ?? new Date(),
  });
  if (!instance || String(instance.businessId) !== String(params.businessId)) {
    return {
      ok: false,
      reason: "invalid",
      detail: "SalesInstance not found for this business",
    };
  }
  if (instance.salesInstanceStatus === "Closed") {
    return {
      ok: false,
      reason: "invalid",
      detail: "SalesInstance is closed",
    };
  }

  const priced = await applyPromotionsToOrders({
    businessId: params.businessId,
    ordersArr: drafts,
    flow: "seated",
    session: params.session,
  });
  if (typeof priced === "string") {
    return { ok: false, reason: "invalid", detail: priced };
  }

  const costs = await recomputeOrderCosts({
    lines: drafts,
    session: params.session,
  });
  for (let i = 0; i < priced.length; i++) {
    priced[i].orderCostPrice = costs[i];
  }

  for (let i = 0; i < drafts.length; i++) {
    if (!orderPriceMatches(drafts[i], priced[i])) {
      return {
        ok: false,
        reason: "invalid",
        detail: "Order price or promotion does not match server calculation",
      };
    }
  }

  // Freeze each line's price components (main good + add-on occurrences)
  // with the matched price: later catalogue edits never alter them. The
  // frozen sum must still be the drafted gross — a catalogue price edit
  // since the draft was priced refuses the send instead of silently
  // rebasing the settlement-tax allocation.
  let frozenLines: Array<DraftLean & { components: IOrderComponent[] }>;
  try {
    frozenLines = await freezeOrderComponents({
      lines: drafts,
      businessId: params.businessId,
      session: params.session,
      requireGrossMatch: true,
    });
  } catch (error) {
    if (error instanceof FreezeOrderComponentsError) {
      return { ok: false, reason: "invalid", detail: error.detail };
    }
    throw error;
  }

  // Stock moves exactly once for the whole batch.
  const goodsIds = drafts.flatMap(lineGoodIds);
  const stockResult = await updateDynamicCountSupplierGood(
    goodsIds,
    "remove",
    params.session,
  );
  if (stockResult !== true) {
    return { ok: false, reason: "invalid", detail: stockResult };
  }

  const now = params.now ?? new Date();
  const identificationCode = await issueUniqueIdentificationCode({
    businessId: params.businessId,
    session: params.session,
    now,
    random: params.random,
  });
  if (!identificationCode) {
    // The client sent a valid batch; running out of codes is a server failure.
    throw new Error("Could not issue a unique identification code");
  }

  const [batch] = await Batch.create(
    [
      {
        identificationCode,
        businessId: params.businessId,
        salesInstanceId,
        sentByUserId: params.sentByUserId,
        // Staff send is the only path in this slice.
        sentAsRole: "employee",
        sentAt: now,
        slices: [{ fulfilmentStatus: "Sent", setAt: now }],
      },
    ],
    { session: params.session },
  );

  const updates = frozenLines.map((line, i) => {
    const set: {
      orderStatus: "Sent";
      batchId: Types.ObjectId;
      orderGrossPrice: number;
      orderNetPrice: number;
      orderCostPrice?: number;
      discountPercentage?: number;
      components: IOrderComponent[];
    } = {
      orderStatus: "Sent",
      batchId: batch._id,
      // Freeze the matched trio. Gross is the recompute input; cost is the
      // sum of the stored good and add-on costs.
      orderGrossPrice: priced[i].orderGrossPrice,
      orderNetPrice: priced[i].orderNetPrice,
      orderCostPrice: priced[i].orderCostPrice,
      components: line.components,
    };
    if (priced[i].discountPercentage !== undefined) {
      set.discountPercentage = priced[i].discountPercentage;
    }
    return {
      updateOne: {
        filter: { _id: line._id, orderStatus: "Draft" },
        update: { $set: set },
      },
    };
  });

  const bulk = await Order.bulkWrite(updates, { session: params.session });
  if (bulk.modifiedCount !== drafts.length) {
    // The write only matches drafts. A short count means one was no longer a draft.
    return { ok: false, reason: "not_draft" };
  }

  // The first send of a work day opens that day's report in this same
  // transaction; later sends reuse it. The instance's opening anchor keeps
  // late service after midnight on the day it opened in.
  let workDay = instance.workDay;
  let dailyReferenceNumber = instance.dailyReferenceNumber;
  if (!workDay || dailyReferenceNumber === undefined) {
    const anchor = await resolveWorkDayAnchor({
      businessId: params.businessId,
      session: params.session,
      now,
    });
    workDay = workDay ?? anchor.workDay;
    dailyReferenceNumber =
      dailyReferenceNumber ?? anchor.dailyReferenceNumber;
  }
  await openDailyReport({
    businessId: params.businessId,
    workDay,
    dailyReferenceNumber,
    session: params.session,
  });
  await refreshDailySalesReport({
    businessId: params.businessId,
    workDay,
    dailyReferenceNumber,
    session: params.session,
  });

  const orders = (await Order.find({ _id: { $in: orderIds } })
    .session(params.session)
    .lean()) as unknown as IOrder[];

  return {
    ok: true,
    batch: batch.toObject() as unknown as IBatch,
    orders,
  };
};

export default sendBatch;
