/**
 * Maps a draft-order DTO (client-settable fields, ObjectIds as strings) to the
 * `Partial<IOrder>` shape the order helpers (`ordersArrValidation`,
 * `applyPromotionsToOrders`, `createOrders`, `createDraftOrder`) consume.
 * Shared by the orders and salesInstances routes so the DTO-to-domain bridge
 * lives in one place.
 */
import { Types } from "mongoose";
import type { IOrder } from "restaurant-pos-packages/interfaces/IOrder";
import type {
  DraftOrderLine,
  OrderItem,
} from "restaurant-pos-packages/schemas/orders";

/** Map one order-line DTO to a prepared `Partial<IOrder>`. */
export const toPreparedOrder = (order: DraftOrderLine): Partial<IOrder> => ({
  orderGrossPrice: order.orderGrossPrice,
  orderNetPrice: order.orderNetPrice,
  orderCostPrice: order.orderCostPrice,
  businessGoodId: new Types.ObjectId(order.businessGoodId),
  addOns: order.addOns?.map((addOnId) => new Types.ObjectId(addOnId)),
  choiceSelections: order.choiceSelections?.map((selection) => ({
    choiceGroupId: new Types.ObjectId(selection.choiceGroupId),
    choiceLabel: selection.choiceLabel,
  })),
  allergens: order.allergens,
  promotionApplyed: order.promotionApplyed,
  comments: order.comments,
});

const toPreparedOrders = (ordersArr: OrderItem[]): Partial<IOrder>[] =>
  ordersArr.map(toPreparedOrder);

export default toPreparedOrders;
