/**
 * Create one draft order on an open staff tab.
 *
 * A draft moves no stock and sits in no batch: it is a freely editable line
 * (one main good plus add-ons, choice selections and a kitchen comment) that
 * only becomes committed when a later send marks it `Sent`. The sales instance
 * must exist, belong to the business and not be closed; the goods and choice
 * selections are validated against the business. Gross and net prices are
 * stored exactly as the client sent them (no server-side promotion or price
 * check — that happens at send), so they are the client's estimate, not a
 * server recomputation. Cost is the exception: the goods projections never
 * carry `costPrice`, so no client can estimate it — the server stamps the
 * recomputed stored cost here, and the send-time match then compares
 * like with like.
 *
 * Returns a typed refusal the route maps to the right problem status; genuine
 * failures throw and become `500`s, not `400`s.
 */
import { Types } from "mongoose";
import type { IOrder } from "restaurant-pos-packages/interfaces/IOrder";
import type {
  BillingStatus,
  OrderStatus,
} from "restaurant-pos-packages/enums";

import Order from "../models/order.ts";
import SalesInstance from "../models/salesInstance.ts";
import SalesPoint from "../models/salesPoint.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { recomputeOrderCosts } from "./recomputeOrderCost.ts";
import { validateOrderLine } from "./validateOrderLine.ts";

export interface CreateDraftOrderParams {
  dailyReferenceNumber: number;
  order: Partial<IOrder>;
  createdByUserId: Types.ObjectId;
  salesInstanceId: Types.ObjectId;
  businessId: Types.ObjectId;
}

export type CreateDraftOrderResult =
  | { ok: true; order: IOrder }
  | { ok: false; reason: "invalid"; detail: string };

const createDraftOrder = async (
  params: CreateDraftOrderParams,
): Promise<CreateDraftOrderResult> => {
  const salesInstance = (await SalesInstance.findOne(
    withSoftDeleteFilter({
      _id: params.salesInstanceId,
      businessId: params.businessId,
    }),
  )
    .select("salesInstanceStatus salesPointId dailyReferenceNumber")
    .lean()) as {
    salesInstanceStatus?: string;
    salesPointId?: Types.ObjectId;
    dailyReferenceNumber?: number;
  } | null;

  if (!salesInstance) {
    return {
      ok: false,
      reason: "invalid",
      detail: "SalesInstance not found for this business!",
    };
  }
  if (salesInstance.salesInstanceStatus === "Closed") {
    return {
      ok: false,
      reason: "invalid",
      detail: "SalesInstance is closed!",
    };
  }
  if (
    salesInstance.dailyReferenceNumber !== undefined &&
    salesInstance.dailyReferenceNumber !== params.dailyReferenceNumber
  ) {
    return {
      ok: false,
      reason: "invalid",
      detail: "dailyReferenceNumber must match the owning sales instance",
    };
  }

  const salesPointOk = await SalesPoint.findOne(
    withSoftDeleteFilter({
      _id: salesInstance.salesPointId,
      businessId: params.businessId,
    }),
  )
    .select("_id")
    .lean();
  if (!salesPointOk) {
    return {
      ok: false,
      reason: "invalid",
      detail: "SalesPoint not found for this business!",
    };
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

  const [orderCostPrice] = await recomputeOrderCosts({
    lines: [
      {
        businessGoodId: params.order.businessGoodId,
        addOns: params.order.addOns,
      },
    ],
  });

  const created = await Order.create({
    dailyReferenceNumber: params.dailyReferenceNumber,
    billingStatus: "Open" as BillingStatus,
    orderStatus: "Draft" as OrderStatus,
    createdByUserId: params.createdByUserId,
    createdAsRole: "employee",
    salesInstanceId: params.salesInstanceId,
    businessId: params.businessId,
    orderGrossPrice: params.order.orderGrossPrice,
    orderNetPrice: params.order.orderNetPrice,
    orderCostPrice,
    businessGoodId: params.order.businessGoodId,
    addOns: params.order.addOns ?? undefined,
    choiceSelections: params.order.choiceSelections ?? undefined,
    allergens: params.order.allergens ?? undefined,
    promotionApplyed: params.order.promotionApplyed ?? undefined,
    comments: params.order.comments ?? undefined,
  });

  return { ok: true, order: created.toObject() as unknown as IOrder };
};

export default createDraftOrder;
