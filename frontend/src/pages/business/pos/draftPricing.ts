/**
 * POS draft pricing — gross/net estimates for one workspace draft line.
 *
 * Gross is the main good plus each add-on occurrence; net and the applied
 * promotion come from the shared promotion algorithm the backend runs at
 * batch send, so a draft estimate matches the server's send-time evaluation.
 * Amounts round to the business currency's minor unit (`digits`), as the
 * server rounds them. Cost reads 0: the goods projections carry no cost,
 * and the server stamps the recomputed stored cost on the draft itself
 * (see `createDraftOrder`), so the send-time cost match compares like
 * with like without exposing `costPrice` to the client.
 */
import {
  priceOrdersWithPromotions,
  type PromotionPricingPromotion,
} from "restaurant-pos-packages/utils/promotionPricing";

export interface PricableGood {
  id: string;
  sellingPrice: number;
}

export interface DraftLinePricing {
  orderGrossPrice: number;
  orderNetPrice: number;
  orderCostPrice: number;
  promotionApplyed?: string;
}

const roundMoney = (value: number, digits: number): number =>
  Math.round((value + Number.EPSILON) * 10 ** digits) / 10 ** digits;

export function priceDraftLine(input: {
  mainGood: PricableGood;
  /** Add-on occurrences in order; repeats are charged per occurrence. */
  addOns: readonly PricableGood[];
  promotions?: readonly PromotionPricingPromotion[];
  atDateTime?: Date;
  timeZone?: string;
  /** Business currency minor-unit digits (0 for JPY); defaults to 2. */
  digits?: number;
}): DraftLinePricing {
  const digits = input.digits ?? 2;
  const goods = [input.mainGood, ...input.addOns];
  const orderGrossPrice = roundMoney(
    goods.reduce((total, good) => total + good.sellingPrice, 0),
    digits,
  );

  const [priced] = priceOrdersWithPromotions({
    promotions: input.promotions ?? [],
    ordersArr: [
      {
        orderGrossPrice,
        orderCostPrice: 0,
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
    orderNetPrice: roundMoney(priced.orderNetPrice, digits),
    orderCostPrice: 0,
    promotionApplyed: priced.promotionApplyed,
  };
}
