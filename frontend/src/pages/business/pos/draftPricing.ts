/**
 * POS draft pricing — gross/net/cost estimates for one workspace draft line.
 *
 * Gross is the main good plus each add-on occurrence; net and the applied
 * promotion come from the shared promotion algorithm the backend runs at
 * batch send, so a draft estimate matches the server's send-time evaluation.
 * Cost sums any `costPrice` the goods payload carries (the staff projection
 * today carries none, so estimates read 0 until recipe costing lands).
 */
import {
  priceOrdersWithPromotions,
  type PromotionPricingPromotion,
} from "restaurant-pos-packages/utils/promotionPricing";

export interface PricableGood {
  id: string;
  sellingPrice: number;
  costPrice?: number;
}

export interface DraftLinePricing {
  orderGrossPrice: number;
  orderNetPrice: number;
  orderCostPrice: number;
  promotionApplyed?: string;
}

const roundMoney = (value: number): number =>
  Math.round((value + Number.EPSILON) * 100) / 100;

export function priceDraftLine(input: {
  mainGood: PricableGood;
  /** Add-on occurrences in order; repeats are charged per occurrence. */
  addOns: readonly PricableGood[];
  promotions?: readonly PromotionPricingPromotion[];
  atDateTime?: Date;
  timeZone?: string;
}): DraftLinePricing {
  const goods = [input.mainGood, ...input.addOns];
  const orderGrossPrice = roundMoney(
    goods.reduce((total, good) => total + good.sellingPrice, 0),
  );
  const orderCostPrice = roundMoney(
    goods.reduce((total, good) => total + (good.costPrice ?? 0), 0),
  );

  const [priced] = priceOrdersWithPromotions({
    promotions: input.promotions ?? [],
    ordersArr: [
      {
        orderGrossPrice,
        orderCostPrice,
        businessGoodId: input.mainGood.id,
        addOns: input.addOns.map((good) => good.id),
      },
    ],
    flow: "seated",
    atDateTime: input.atDateTime,
    timeZone: input.timeZone,
  });

  return {
    orderGrossPrice,
    orderNetPrice: roundMoney(priced.orderNetPrice),
    orderCostPrice,
    promotionApplyed: priced.promotionApplyed,
  };
}
