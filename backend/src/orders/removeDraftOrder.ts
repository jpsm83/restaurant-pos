/**
 * Remove a draft order outright.
 *
 * A draft was never committed, so nothing is restored and nothing is recorded:
 * the order is hard-deleted and no stock moves. Only a `Draft` order may be
 * removed here; a sent order is cancelled through the manager-gated path.
 * Returns a typed refusal the route maps to a `404`; genuine failures throw
 * and become `500`s, not `400`s.
 */
import { Types } from "mongoose";

import Order from "../models/order.ts";

export type RemoveDraftOrderResult =
  | { ok: true }
  | { ok: false; reason: "not_found" };

const removeDraftOrder = async (
  orderId: Types.ObjectId,
): Promise<RemoveDraftOrderResult> => {
  const result = await Order.deleteOne({
    _id: orderId,
    orderStatus: "Draft",
  });
  if (result.deletedCount !== 1) {
    return { ok: false, reason: "not_found" };
  }
  return { ok: true };
};

export default removeDraftOrder;
