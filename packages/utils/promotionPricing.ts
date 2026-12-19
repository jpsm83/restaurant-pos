/**
 * Shared promotion pricing — the one pure promotion evaluation used by the
 * backend at batch send and by the frontend for POS draft estimates, so the
 * two cannot drift. The backend loads the business's promotions from the
 * database and delegates here; the frontend passes the promotions it has.
 *
 * Period bounds accept `Date` (backend lean documents) or ISO strings
 * (frontend API payloads). Multi-buy types are single-order approximations:
 * two-for-one as 50% off, three-for-two as 33.33% off, second-half-price as
 * 25% off. The weekday is resolved in the supplied `timeZone` (the venue's
 * zone, per the promotions product doc); when none is supplied (or it does
 * not resolve), the weekday is taken in UTC, so the backend and the POS
 * always evaluate the same day even for venues with no stored zone instead
 * of each device's own local weekday drifting across midnight. Discount
 * magnitudes are clamped to the gross (`fixedPrice` nets into `[0, gross]`,
 * percentages into `[0, 100]`), so a malformed stored promotion can never
 * price a line below zero. This module has no runtime imports, so it is
 * safe in the frontend bundle.
 */

/** Ids compare by string value, so backend ObjectIds and frontend string ids both work. */
export type PromotionPricingId = string | { toString(): string };

/**
 * Canonical discount-type shape. `interfaces/IPromotion.ts` aliases it as
 * `PromotionType`, so the document contract and this module cannot drift.
 */
export type PromotionPricingType = {
  fixedPrice?: number;
  discountPercent?: number;
  twoForOne?: boolean;
  threeForTwo?: boolean;
  secondHalfPrice?: boolean;
  fullComplimentary?: boolean;
  [key: string]: number | boolean | undefined;
};

export interface PromotionPricingPromotion {
  promotionName: string;
  promotionPeriod: { start: Date | string; end: Date | string };
  weekDays: readonly string[];
  activePromotion: boolean;
  promotionType: PromotionPricingType;
  businessGoodsToApplyIds?: readonly PromotionPricingId[] | null;
  applyToDelivery?: boolean;
}

export interface PromotionPricingOrder<
  Id extends PromotionPricingId = PromotionPricingId,
> {
  orderGrossPrice?: number;
  orderCostPrice?: number;
  businessGoodId?: Id;
  addOns?: readonly Id[];
}

export interface PricedPromotionOrder<
  Id extends PromotionPricingId = PromotionPricingId,
> {
  orderGrossPrice: number;
  orderNetPrice: number;
  orderCostPrice?: number;
  /** Undefined only for orders that arrived without a business good (passthrough). */
  businessGoodId: Id | undefined;
  addOns?: Id[];
  promotionApplyed?: string;
  discountPercentage?: number;
}

export interface PriceOrdersWithPromotionsInput<
  Id extends PromotionPricingId = PromotionPricingId,
> {
  promotions: readonly PromotionPricingPromotion[];
  ordersArr: readonly PromotionPricingOrder<Id>[];
  atDateTime?: Date;
  /**
   * Promotion applicability context.
   * - "delivery": include only promotions where applyToDelivery === true
   * - "seated" (or omitted): apply promotions where applyToDelivery !== true
   */
  flow?: "delivery" | "seated";
  /**
   * IANA timezone the weekday is resolved in (the venue's zone). Omit (or
   * pass an unresolvable zone) to resolve the weekday in UTC, identically
   * on backend and frontend.
   */
  timeZone?: string;
}

const weekDaysByIndex = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const toTime = (value: Date | string): number =>
  value instanceof Date ? value.getTime() : new Date(value).getTime();

const utcWeekDayName = (at: Date): string =>
  weekDaysByIndex[at.getUTCDay()];

const resolveWeekDayName = (at: Date, timeZone?: string): string => {
  if (!timeZone) return utcWeekDayName(at);

  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "long",
    }).format(at);
  } catch {
    // An unsupported stored zone falls back to the UTC weekday — the same
    // answer on every device — instead of failing the whole pricing run.
    return utcWeekDayName(at);
  }
};

const isWithinPromotionWindow = (
  promo: PromotionPricingPromotion,
  at: Date,
  weekDayName: string,
): boolean => {
  const atTime = at.getTime();
  if (
    atTime < toTime(promo.promotionPeriod.start) ||
    atTime > toTime(promo.promotionPeriod.end)
  ) {
    return false;
  }

  if (!promo.weekDays.includes(weekDayName)) return false;

  return promo.activePromotion === true;
};

const promotionTargetsOrder = (
  promo: PromotionPricingPromotion,
  businessGoodsIds: PromotionPricingId[],
): boolean => {
  if (
    !promo.businessGoodsToApplyIds ||
    promo.businessGoodsToApplyIds.length === 0
  ) {
    return true;
  }

  const idsSet = new Set(
    promo.businessGoodsToApplyIds.map((id) => id.toString()),
  );

  return businessGoodsIds.some((id) => idsSet.has(id.toString()));
};

type EffectiveDiscount =
  | { mode: "fixedPrice"; fixedPrice: number }
  | { mode: "percent"; percent: number }
  | { mode: "fullComplimentary" }
  | null;

const getEffectiveDiscount = (
  promotionType: PromotionPricingType,
): EffectiveDiscount => {
  if (typeof promotionType.fixedPrice === "number") {
    return { mode: "fixedPrice", fixedPrice: promotionType.fixedPrice };
  }

  if (typeof promotionType.discountPercent === "number") {
    return { mode: "percent", percent: promotionType.discountPercent };
  }

  if (promotionType.fullComplimentary) {
    return { mode: "fullComplimentary" };
  }

  if (promotionType.twoForOne) {
    return { mode: "percent", percent: 50 };
  }

  if (promotionType.threeForTwo) {
    return { mode: "percent", percent: 33.33 };
  }

  if (promotionType.secondHalfPrice) {
    return { mode: "percent", percent: 25 };
  }

  return null;
};

const applySinglePromotionToOrder = (
  orderGrossPrice: number,
  promotion: PromotionPricingPromotion,
): {
  netPrice: number;
  promotionName?: string;
  discountPercentage?: number;
} => {
  const effective = getEffectiveDiscount(promotion.promotionType);

  if (!effective) {
    return { netPrice: orderGrossPrice };
  }

  if (effective.mode === "fullComplimentary") {
    return {
      netPrice: 0,
      promotionName: promotion.promotionName,
      discountPercentage: 100,
    };
  }

  if (effective.mode === "fixedPrice") {
    // Clamp into [0, gross]: a malformed negative fixed price must not
    // produce a negative (bill-offsetting) line, nor a fixed price above
    // the gross a negative discount.
    const netPrice = Math.min(
      Math.max(effective.fixedPrice, 0),
      orderGrossPrice,
    );
    return {
      netPrice,
      promotionName: promotion.promotionName,
      discountPercentage:
        orderGrossPrice > 0
          ? ((orderGrossPrice - netPrice) / orderGrossPrice) * 100
          : undefined,
    };
  }

  const percent = Math.min(Math.max(effective.percent, 0), 100);
  const discountValue = (orderGrossPrice * percent) / 100;
  const netPrice = Math.max(orderGrossPrice - discountValue, 0);

  return {
    netPrice,
    promotionName: promotion.promotionName,
    discountPercentage: percent,
  };
};

/**
 * Price orders against the given promotions: the lowest resulting net price
 * wins (the first promotion wins a tie), and an order with no gross price or
 * no business good is returned unchanged. `orderCostPrice` passes through
 * untouched — cost is recomputed separately by the caller.
 */
export function priceOrdersWithPromotions<
  Id extends PromotionPricingId = PromotionPricingId,
>(params: PriceOrdersWithPromotionsInput<Id>): PricedPromotionOrder<Id>[] {
  const { promotions, ordersArr, flow, timeZone } = params;
  const atDateTime = params.atDateTime ?? new Date();
  const weekDayName = resolveWeekDayName(atDateTime, timeZone);

  const applicablePromotions = promotions.filter((promo) =>
    isWithinPromotionWindow(promo, atDateTime, weekDayName),
  );

  const isDeliveryFlow = flow === "delivery";
  const scopedPromotions = applicablePromotions.filter((promo) => {
    const applyToDelivery = promo.applyToDelivery === true;
    return isDeliveryFlow ? applyToDelivery : !applyToDelivery;
  });

  return ordersArr.map((order) => {
    const gross = order.orderGrossPrice ?? 0;
    const businessGoodId = order.businessGoodId;
    const addOns = order.addOns ?? [];
    const orderCostPrice = order.orderCostPrice;

    const base: PricedPromotionOrder<Id> = {
      orderGrossPrice: gross,
      orderNetPrice: gross,
      orderCostPrice,
      businessGoodId,
      addOns: addOns.length ? [...addOns] : undefined,
    };

    if (!gross || !businessGoodId) {
      return base;
    }

    const promosForOrder = scopedPromotions.filter((promo) =>
      promotionTargetsOrder(promo, [businessGoodId]),
    );

    if (!promosForOrder.length) {
      return {
        ...base,
        promotionApplyed: undefined,
        discountPercentage: undefined,
      };
    }

    let bestResult = {
      netPrice: gross,
      promotionName: undefined as string | undefined,
      discountPercentage: undefined as number | undefined,
    };

    for (const promo of promosForOrder) {
      const result = applySinglePromotionToOrder(gross, promo);

      if (result.netPrice < bestResult.netPrice) {
        bestResult = {
          netPrice: result.netPrice,
          promotionName: result.promotionName,
          discountPercentage: result.discountPercentage,
        };
      }
    }

    return {
      ...base,
      orderNetPrice: bestResult.netPrice,
      promotionApplyed: bestResult.promotionName,
      discountPercentage: bestResult.discountPercentage,
    };
  });
}
