/**
 * Create one draft order on an open staff tab.
 *
 * A draft moves no stock and sits in no batch: it is a freely editable line
 * (one main good plus add-ons, choice selections and a kitchen comment) that
 * only becomes committed when a later send marks it `Sent`. The sales instance
 * must exist, belong to the business and not be closed; the goods and choice
 * selections are validated against the business. Returns the created order or
 * a human-readable refusal.
 */
import { Types } from "mongoose";
import type { IOrder } from "restaurant-pos-packages/interfaces/IOrder";

import Order from "../models/order.ts";
import SalesInstance from "../models/salesInstance.ts";
import SalesPoint from "../models/salesPoint.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { validateDraftLine } from "./validateDraftLine.ts";

export interface CreateDraftOrderParams {
  dailyReferenceNumber: number;
  order: Partial<IOrder>;
  createdByUserId: Types.ObjectId;
  salesInstanceId: Types.ObjectId;
  businessId: Types.ObjectId;
}

const createDraftOrder = async (
  params: CreateDraftOrderParams,
): Promise<IOrder | string> => {
  try {
    const salesInstance = (await SalesInstance.findOne(
      withSoftDeleteFilter({
        _id: params.salesInstanceId,
        businessId: params.businessId,
      }),
    )
      .select("salesInstanceStatus salesPointId")
      .lean()) as { salesInstanceStatus?: string; salesPointId?: Types.ObjectId } | null;

    if (!salesInstance) {
      return "SalesInstance not found for this business!";
    }
    if (salesInstance.salesInstanceStatus === "Closed") {
      return "SalesInstance is closed!";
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
      return "SalesPoint not found for this business!";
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

    const created = await Order.create({
      dailyReferenceNumber: params.dailyReferenceNumber,
      billingStatus: "Open",
      orderStatus: "Draft",
      createdByUserId: params.createdByUserId,
      createdAsRole: "employee",
      salesInstanceId: params.salesInstanceId,
      businessId: params.businessId,
      orderGrossPrice: params.order.orderGrossPrice,
      orderNetPrice: params.order.orderNetPrice,
      orderCostPrice: params.order.orderCostPrice,
      businessGoodId: params.order.businessGoodId,
      addOns: params.order.addOns ?? undefined,
      choiceSelections: params.order.choiceSelections ?? undefined,
      allergens: params.order.allergens ?? undefined,
      promotionApplyed: params.order.promotionApplyed ?? undefined,
      comments: params.order.comments ?? undefined,
    });

    return created.toObject() as unknown as IOrder;
  } catch (error) {
    return (
      "Create draft order failed! Error: " +
      (error instanceof Error ? error.message : String(error))
    );
  }
};

export default createDraftOrder;
