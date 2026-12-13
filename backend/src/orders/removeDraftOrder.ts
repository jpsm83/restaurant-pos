/**
 * Remove a draft order outright.
 *
 * A draft was never committed, so nothing is restored and nothing is recorded:
 * the order is hard-deleted and no stock moves. Only a `Draft` order may be
 * removed here; a sent order is cancelled through the manager-gated path.
 */
import { Types } from "mongoose";

import Order from "../models/order.ts";

const removeDraftOrder = async (
  orderId: Types.ObjectId,
): Promise<true | string> => {
  try {
    const result = await Order.deleteOne({
      _id: orderId,
      orderStatus: "Draft",
    });
    if (result.deletedCount !== 1) {
      return "Draft order not found!";
    }
    return true;
  } catch (error) {
    return (
      "Remove draft order failed! " +
      (error instanceof Error ? error.message : String(error))
    );
  }
};

export default removeDraftOrder;
