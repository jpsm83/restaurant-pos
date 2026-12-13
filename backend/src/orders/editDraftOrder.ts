/**
 * Edit a draft order's line content in place.
 *
 * Only a `Draft` order may be edited; a sent order is immutable. The edit is a
 * full-line replacement: the main good and prices are always replaced, and an
 * omitted (or empty) add-on / choice-selection / allergen / promotion /
 * comment field is cleared. A draft still moves no stock and sits in no batch,
 * so editing never touches inventory. Returns the updated order or a
 * human-readable refusal.
 */
import { Types } from "mongoose";
import type { IOrder } from "restaurant-pos-packages/interfaces/IOrder";

import Order from "../models/order.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { validateDraftLine } from "./validateDraftLine.ts";

export interface EditDraftOrderParams {
  orderId: Types.ObjectId;
  order: Partial<IOrder>;
  businessId: Types.ObjectId;
}

const isEmpty = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  value === "" ||
  (Array.isArray(value) && value.length === 0);

const editDraftOrder = async (
  params: EditDraftOrderParams,
): Promise<IOrder | string> => {
  try {
    const existing = (await Order.findOne(
      withSoftDeleteFilter({ _id: params.orderId, businessId: params.businessId }),
    )
      .select("orderStatus")
      .lean()) as { orderStatus?: string } | null;

    if (!existing) {
      return "Order not found!";
    }
    if (existing.orderStatus !== "Draft") {
      return "Only draft orders can be edited!";
    }

    const lineOk = await validateDraftLine({
      businessId: params.businessId,
      goods: {
        businessGoodId: params.order.businessGoodId as Types.ObjectId,
        addOns: params.order.addOns,
        choiceSelections: params.order.choiceSelections,
      },
    });
    if (lineOk !== true) {
      return lineOk;
    }

    const set: Record<string, unknown> = {
      businessGoodId: params.order.businessGoodId,
      orderGrossPrice: params.order.orderGrossPrice,
      orderNetPrice: params.order.orderNetPrice,
      orderCostPrice: params.order.orderCostPrice,
    };
    const unset: Record<string, ""> = {};

    const optional: Array<[string, unknown]> = [
      ["addOns", params.order.addOns],
      ["choiceSelections", params.order.choiceSelections],
      ["allergens", params.order.allergens],
      ["promotionApplyed", params.order.promotionApplyed],
      ["comments", params.order.comments],
    ];
    for (const [field, value] of optional) {
      if (isEmpty(value)) {
        unset[field] = "";
      } else {
        set[field] = value;
      }
    }

    const update: Record<string, unknown> = { $set: set };
    if (Object.keys(unset).length > 0) {
      update.$unset = unset;
    }

    const updated = (await Order.findOneAndUpdate(
      withSoftDeleteFilter({ _id: params.orderId, orderStatus: "Draft" }),
      update,
      { returnDocument: "after" },
    ).lean()) as unknown as IOrder | null;

    if (!updated) {
      return "Draft order not found!";
    }
    return updated;
  } catch (error) {
    return (
      "Edit draft order failed! Error: " +
      (error instanceof Error ? error.message : String(error))
    );
  }
};

export default editDraftOrder;
