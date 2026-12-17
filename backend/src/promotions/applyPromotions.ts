/**
 * Backend promotion pricing: loads the business's active promotions from the
 * database, then delegates to the shared pure algorithm in
 * `restaurant-pos-packages/utils/promotionPricing` — the same code the
 * frontend uses for draft estimates, so send-time results cannot drift.
 */
import Business from "../models/business.ts";
import Promotion from "../models/promotion.ts";
import type {
  IPromotionDocLean,
  IPricedOrderOutput,
  IPromotionPricingInput,
} from "restaurant-pos-packages/interfaces/IPromotion";
import { priceOrdersWithPromotions } from "restaurant-pos-packages/utils/promotionPricing";

export type {
  IPromotionPricingInput,
  IPricedOrderOutput,
} from "restaurant-pos-packages/interfaces/IPromotion";

const applyPromotionsToOrders = async (
  params: IPromotionPricingInput,
): Promise<IPricedOrderOutput[] | string> => {
  const { businessId, ordersArr, session, flow } = params;
  const atDateTime = params.atDateTime ?? new Date();

  if (!ordersArr || ordersArr.length === 0) {
    return "ordersArr must contain at least one order to apply promotions!";
  }

  try {
    const activePromotions = (await Promotion.find({
      businessId,
      activePromotion: true,
    })
      .select(
        "promotionName promotionPeriod weekDays activePromotion promotionType businessGoodsToApplyIds applyToDelivery",
      )
      .session(session ?? null)
      .lean()) as unknown as IPromotionDocLean[];

    // The active window's weekday resolves in the venue's timezone (legacy
    // businesses may have none; the shared algorithm then uses local time).
    const business = await Business.findById(businessId)
      .select("timezone")
      .session(session ?? null)
      .lean();

    return priceOrdersWithPromotions({
      promotions: activePromotions,
      ordersArr,
      atDateTime,
      flow,
      timeZone: business?.timezone ?? undefined,
    });
  } catch (error) {
    return "Apply promotions failed! Error: " + error;
  }
};

export default applyPromotionsToOrders;
