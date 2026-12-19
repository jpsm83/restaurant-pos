import type { Types } from "mongoose";
import type { GoodsTaxCategory, TaxCategory } from "../enums.ts";
import { IPaymentMethod } from "./IPaymentMethod.js";
import type { IChoiceSelection } from "./IChoiceGroup.js";

/**
 * One price component frozen at send: a main-good or add-on occurrence with
 * its selling price and tax category as they read at send. Later catalogue
 * edits never alter a sent order's components.
 */
export interface IOrderComponent {
  businessGoodId: Types.ObjectId;
  sellingPrice: number;
  taxCategory?: GoodsTaxCategory;
}

/** One tax-category share stamped on a settled order line. */
export interface IOrderTaxBreakdownShare {
  category: TaxCategory;
  ratePercent: number;
  taxableAmount: number;
  taxAmount: number;
}

export interface IOrder {
  _id: Types.ObjectId;
  dailyReferenceNumber: number;
  billingStatus?: string;
  billingReasonCode?: string;
  billingReasonNote?: string;
  orderStatus?: string;
  orderGrossPrice: number;
  orderNetPrice: number;
  orderCostPrice: number;
  createdByUserId?: Types.ObjectId;
  createdAsRole?: "employee" | "customer";
  salesInstanceId: Types.ObjectId;
  businessGoodId: Types.ObjectId;
  addOns?: Types.ObjectId[];
  /** Server-owned components frozen at send; absent on drafts and on lines sent before components were recorded. */
  components?: IOrderComponent[];
  choiceSelections?: IChoiceSelection[];
  batchId?: Types.ObjectId;
  businessId: Types.ObjectId;
  /**
   * Tax drawn out of `orderNetPrice`, recorded as a snapshot at settlement
   * (the per-component allocation rules live in the settlement tax module).
   * Absent until the line settles; 0 on void/invitation lines.
   */
  orderTaxAmount?: number;
  /**
   * Per-tax-category split of `orderTaxAmount`, stamped alongside it at
   * settlement. Absent on legacy settled lines; those fall back to
   * attributing their stamped tax to the resolved main/component category.
   */
  orderTaxBreakdown?: IOrderTaxBreakdownShare[];
  /**
   * Tip-category tax drawn out of `orderTips` when the legacy close path
   * records an overage tip. On the Payment path, tip tax lives on the
   * Payment (`tipTaxAmount`) instead.
   */
  orderTipTaxAmount?: number;
  orderTips?: number;
  paymentMethod?: IPaymentMethod[];
  allergens?: string[];
  promotionApplyed?: string;
  discountPercentage?: number;
  comments?: string;
  deleted?: boolean;
  deletedAt?: Date;
  deletedBy?: Types.ObjectId;
}
