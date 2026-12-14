/**
 * The goods a daily-report row records for one order.
 *
 * The main good is one line. Each add-on is another. Prices sit on the main
 * good only, and only when the caller is posting a priced line.
 */

import { Types } from "mongoose";
import type { IGoodsReduced } from "restaurant-pos-packages/interfaces/IDailySalesReport";

export interface OrderReportLineSource {
  businessGoodId?: Types.ObjectId;
  addOns?: Types.ObjectId[];
  orderGrossPrice?: number;
  orderCostPrice?: number;
}

export function orderReportLines(
  order: OrderReportLineSource,
  priced: boolean,
): IGoodsReduced[] {
  const goods: IGoodsReduced[] = [];
  if (order.businessGoodId) {
    goods.push(
      priced
        ? {
            businessGoodId: order.businessGoodId,
            quantity: 1,
            totalPrice: order.orderGrossPrice,
            totalCostPrice: order.orderCostPrice,
          }
        : { businessGoodId: order.businessGoodId, quantity: 1 },
    );
  }
  for (const addOnId of order.addOns ?? []) {
    goods.push({ businessGoodId: addOnId, quantity: 1 });
  }
  return goods;
}
