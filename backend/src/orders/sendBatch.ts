/**
 * Send a chosen set of draft orders as one batch.
 *
 * The single transaction that commits a round of drafts: it verifies every
 * order is a draft on one tab of one business, independently recomputes the
 * price through the promotion seam and refuses a client/server mismatch, moves
 * stock exactly once, issues the batch's server-owned identification code, and
 * marks the orders `Sent` (immutable) with their matched price and cost frozen.
 *
 * Returns a typed refusal the route maps to the right problem status; genuine
 * failures throw and become `500`s, not `400`s.
 */
import { ClientSession, Types } from "mongoose";
import type { IOrder } from "restaurant-pos-packages/interfaces/IOrder";
import type { IBatch } from "restaurant-pos-packages/interfaces/IBatch";

import Batch from "../models/batch.ts";
import Order from "../models/order.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import updateDynamicCountSupplierGood from "../inventories/updateDynamicCountSupplierGood.ts";
import applyPromotionsToOrders from "../promotions/applyPromotions.ts";
import {
  generateIdentificationCode,
  type RandomSource,
} from "./identificationCode.ts";
import orderPriceMatches from "./orderPriceMatches.ts";

const MAX_CODE_ATTEMPTS = 5;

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

/** Issue a code unique within the business, redrawing on collision. */
const issueUniqueIdentificationCode = async (params: {
  businessId: Types.ObjectId;
  session: ClientSession;
  now: Date;
  random?: RandomSource;
}): Promise<string | null> => {
  for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
    const candidate = generateIdentificationCode(params.now, params.random);
    const existing = await Batch.findOne(
      withSoftDeleteFilter(
        { businessId: params.businessId, identificationCode: candidate },
        true,
      ),
    )
      .select("_id")
      .session(params.session)
      .lean();
    if (!existing) {
      return candidate;
    }
  }
  return null;
};

const sendBatch = async (params: SendBatchParams): Promise<SendBatchResult> => {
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

  const priced = await applyPromotionsToOrders({
    businessId: params.businessId,
    ordersArr: drafts,
    flow: "seated",
    session: params.session,
  });
  if (typeof priced === "string") {
    return { ok: false, reason: "invalid", detail: priced };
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

  // Stock moves exactly once for the whole batch.
  const goodsIds = drafts.flatMap((order) => [
    order.businessGoodId as Types.ObjectId,
    ...(order.addOns ?? []),
  ]);
  const stockResult = await updateDynamicCountSupplierGood(
    goodsIds,
    "remove",
    params.session,
  );
  if (stockResult !== true) {
    return {
      ok: false,
      reason: "invalid",
      detail: `updateDynamicCountSupplierGood failed! Error: ${stockResult}`,
    };
  }

  const now = params.now ?? new Date();
  const identificationCode = await issueUniqueIdentificationCode({
    businessId: params.businessId,
    session: params.session,
    now,
    random: params.random,
  });
  if (!identificationCode) {
    return {
      ok: false,
      reason: "invalid",
      detail: "Could not issue a unique identification code",
    };
  }

  const [batch] = await Batch.create(
    [
      {
        identificationCode,
        businessId: params.businessId,
        salesInstanceId,
        sentByUserId: params.sentByUserId,
        // Employee-only in 3.4; the customer self-order path arrives later
        // (#396–#398) and widens this back to a role parameter.
        sentAsRole: "employee",
        sentAt: now,
        slices: [{ fulfilmentStatus: "Sent", setAt: now }],
      },
    ],
    { session: params.session },
  );

  const updates = drafts.map((draft, i) => {
    const set: Record<string, unknown> = {
      orderStatus: "Sent",
      batchId: batch._id,
      // Gross is the recompute input, not a server-derived output, but it is
      // frozen here too so the committed order carries the full matched trio.
      orderGrossPrice: priced[i].orderGrossPrice,
      orderNetPrice: priced[i].orderNetPrice,
      // Cost passes through the promotion seam unchanged (no server recompute
      // until 6.5 derived cost); the promotion output always carries it.
      orderCostPrice: priced[i].orderCostPrice,
    };
    if (priced[i].discountPercentage !== undefined) {
      set.discountPercentage = priced[i].discountPercentage;
    }
    return {
      updateOne: {
        filter: { _id: draft._id, orderStatus: "Draft" },
        update: { $set: set },
      },
    };
  });

  const bulk = await Order.bulkWrite(updates, { session: params.session });
  if (bulk.modifiedCount !== drafts.length) {
    return {
      ok: false,
      reason: "invalid",
      detail: "Failed to commit all orders in the batch",
    };
  }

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
