import type { Types } from "mongoose";
import { IPaymentMethod } from "./IPaymentMethod.js";
import type { IChoiceSelection } from "./IChoiceGroup.js";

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
  choiceSelections?: IChoiceSelection[];
  batchId?: Types.ObjectId;
  businessId: Types.ObjectId;
  /**
   * Tax drawn out of `orderNetPrice` at the good's category rate, recorded
   * as a snapshot at settlement. Absent until the line settles; 0 on
   * void/invitation lines.
   */
  orderTaxAmount?: number;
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
