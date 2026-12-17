import type { Types } from "mongoose";
import type { ClientSession } from "mongoose";
import { IOrder } from "./IOrder.ts";
import type {
  PricedPromotionOrder,
  PromotionPricingOrder,
  PromotionPricingPromotion,
  PromotionPricingType,
} from "../utils/promotionPricing.ts";

export interface IPromotionPeriod {
  start: Date;
  end: Date;
}

export type WeekDays = string[];
export type ObjectId = Types.ObjectId;

/** Canonical shape lives in `utils/promotionPricing`; this alias keeps the document name. */
export type PromotionType = PromotionPricingType;

export interface IPromotionPricingInput {
  businessId: ObjectId;
  ordersArr: Array<
    PromotionPricingOrder<ObjectId> &
      Pick<
        Partial<IOrder>,
        "orderNetPrice" | "promotionApplyed" | "discountPercentage"
      >
  >;
  atDateTime?: Date;
  session?: ClientSession;
  /**
   * Promotion applicability context.
   * - "delivery": include only promotions where applyToDelivery === true
   * - "seated": apply promotions where applyToDelivery !== true (false or undefined)
   */
  flow?: "delivery" | "seated";
}

/** Priced-order shape of the shared algorithm, with backend ObjectId ids. */
export type IPricedOrderOutput = PricedPromotionOrder<ObjectId>;

/**
 * Lean projection of the `Promotion` document used by `applyPromotionsToOrders`:
 * the shared promotion shape narrowed to backend `Date`s and ObjectIds.
 */
export type IPromotionDocLean = Omit<
  PromotionPricingPromotion,
  "promotionPeriod" | "businessGoodsToApplyIds" | "weekDays"
> & {
  promotionPeriod: IPromotionPeriod;
  weekDays: WeekDays;
  businessGoodsToApplyIds?: ObjectId[];
};

export interface IPromotion {
  _id?: Types.ObjectId;
  promotionName: string;
  promotionPeriod: IPromotionPeriod;
  weekDays: string[];
  activePromotion: boolean;
  promotionType: PromotionType;
  businessId: Types.ObjectId;
  businessGoodsToApplyIds?: Types.ObjectId[];
  applyToDelivery?: boolean;
  description?: string;
  deleted?: boolean;
  deletedAt?: Date;
  deletedBy?: Types.ObjectId;
}
