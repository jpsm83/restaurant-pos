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
