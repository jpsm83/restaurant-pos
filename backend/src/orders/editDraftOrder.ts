/**
 * Edit a draft order's line content in place.
 *
 * Only a `Draft` order may be edited; a sent order is immutable. The edit is a
 * full-line replacement: the main good and prices are always replaced, and an
 * omitted (or empty) add-on / choice-selection / allergen / promotion /
 * comment field is cleared. A draft still moves no stock and sits in no batch,
 * so editing never touches inventory.
 *
 * The route already fetched the order for its authorization check, so the
 * current `orderStatus` is passed in rather than re-fetched here. The
 * `findOneAndUpdate` still filters on `orderStatus: "Draft"` to stay atomic
 * against a concurrent send. Returns the updated order or a typed refusal the
 * route maps to the right problem status; genuine failures throw and become
 * `500`s, not `400`s.
 */
import { Types } from "mongoose";
import type { IOrder } from "restaurant-pos-packages/interfaces/IOrder";
import type { OrderStatus } from "restaurant-pos-packages/enums";

import Order from "../models/order.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { isDraft } from "./orderLifecycle.ts";
import { recomputeOrderCosts } from "./recomputeOrderCost.ts";
import { validateOrderLine } from "./validateOrderLine.ts";

export interface EditDraftOrderParams {
  orderId: Types.ObjectId;
  order: Partial<IOrder>;
  businessId: Types.ObjectId;
  /** The order's status as last read by the route. */
  orderStatus: OrderStatus;
}

export type EditDraftOrderResult =
  | { ok: true; order: IOrder }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "not_draft" }
  | { ok: false; reason: "invalid"; detail: string };

const isEmpty = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  value === "" ||
  (Array.isArray(value) && value.length === 0);

const editDraftOrder = async (
  params: EditDraftOrderParams,
): Promise<EditDraftOrderResult> => {
  if (!isDraft(params.orderStatus)) {
    return { ok: false, reason: "not_draft" };
  }

  const lineOk = await validateOrderLine({
    businessId: params.businessId,
    goods: {
      businessGoodId: params.order.businessGoodId as Types.ObjectId,
      addOns: params.order.addOns,
      choiceSelections: params.order.choiceSelections,
    },
  });
  if (!lineOk.ok) {
    return { ok: false, reason: "invalid", detail: lineOk.detail };
  }

  // Cost is server-stamped as at draft creation (see createDraftOrder):
  // clients never see `costPrice`, so their estimate cannot be trusted
  // to match the send-time recomputation.
  const [orderCostPrice] = await recomputeOrderCosts({
    lines: [
      {
        businessGoodId: params.order.businessGoodId,
        addOns: params.order.addOns,
      },
    ],
  });

  const set: Record<string, unknown> = {
    businessGoodId: params.order.businessGoodId,
    orderGrossPrice: params.order.orderGrossPrice,
    orderNetPrice: params.order.orderNetPrice,
    orderCostPrice,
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
    return { ok: false, reason: "not_found" };
  }
  return { ok: true, order: updated };
};

export default editDraftOrder;
