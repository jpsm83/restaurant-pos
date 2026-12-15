/**
 * Post-parse price check shared by the orders and self-ordering routes: the
 * client-submitted net price and cost must each be within `PRICE_TOLERANCE`
 * of the server-calculated figures, and the applied promotion must match.
 *
 * `discountPercentage` is server-derived (never client-settable), so it is
 * deliberately not compared — doing so would reject every promoted order.
 */
import type { IOrder } from "restaurant-pos-packages/interfaces/IOrder";

const PRICE_TOLERANCE = 0.01;

type PricedOrder = Pick<
  Partial<IOrder>,
  "orderNetPrice" | "orderCostPrice" | "promotionApplyed"
>;

const withinTolerance = (client: number | undefined, server: number | undefined) =>
  Math.abs((client ?? 0) - (server ?? 0)) <= PRICE_TOLERANCE;

const orderPriceMatches = (
  client: PricedOrder,
  backend: PricedOrder,
): boolean =>
  withinTolerance(client.orderNetPrice, backend.orderNetPrice) &&
  withinTolerance(client.orderCostPrice, backend.orderCostPrice) &&
  client.promotionApplyed === backend.promotionApplyed;

export default orderPriceMatches;
