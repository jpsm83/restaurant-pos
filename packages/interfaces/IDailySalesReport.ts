import type { Types } from "mongoose";
import { IPaymentMethod } from "./IPaymentMethod.js";

export interface IGoodsReduced {
  businessGoodId: Types.ObjectId; // reference to the "Order" model
  quantity: number; // quantity of the good sold or void
  totalPrice?: number; // total price of the good sold or void
  totalCostPrice?: number; // total cost price of the good sold or void
}

/** Void or invitation value grouped by operational-reason code. Notes are not a dimension. */
export interface IReasonValue {
  reasonCode: string;
  totalValue: number;
}

export interface ITaxCategoryValue {
  category: string;
  ratePercent?: number;
  taxableAmount?: number;
  taxAmount: number;
}

export interface IBaseDailySalesReportEntry {
  userId: Types.ObjectId;
  hasOpenSalesInstances?: boolean;
  employeePaymentMethods?: IPaymentMethod[];
  totalSalesBeforeAdjustments?: number;
  totalNetPaidAmount?: number;
  totalTipsReceived?: number;
  totalCostOfGoodsSold?: number;
  totalCustomersServed?: number;
  averageCustomerExpenditure?: number;
  soldGoods?: IGoodsReduced[];
  voidedGoods?: IGoodsReduced[];
  invitedGoods?: IGoodsReduced[];
  totalVoidValue?: number;
  totalInvitedValue?: number;
  voidValueByReason?: IReasonValue[];
  invitedValueByReason?: IReasonValue[];
  /** Stamped Paid-line tax plus payment tip tax attributed to this bucket. */
  totalTaxAmount?: number;
  totalRecordedTax?: number;
  totalRecordedTaxAmount?: number;
  totalTipTaxAmount?: number;
  taxByCategory?: ITaxCategoryValue[];
  taxBreakdown?: ITaxCategoryValue[];
  totalManualDiscountValue?: number;
  totalManualDiscount?: number;
  manualDiscountValueByReason?: IReasonValue[];
  manualDiscountByReason?: IReasonValue[];
}

export interface ISelfOrderingDailySalesReport
  extends IBaseDailySalesReportEntry {
  salesPointId: Types.ObjectId; // required for self-order channel context
}

// Backward-compatible alias used by existing helper/route modules.
export type IActorDailySalesReport = IBaseDailySalesReportEntry;

export interface IDailySalesReport {
  _id?: Types.ObjectId;
  dailyReferenceNumber: number;
  /** Server-owned business-local calendar work day (YYYY-MM-DD); absent on legacy reports. */
  workDay?: string;
  isDailyReportOpen: boolean;
  /** Set when the day is closed and kept after reopen, so a later edit is identifiable. */
  previouslyClosed?: boolean;
  /** Set when a bill changes on a reopened day. Survives the next close. */
  edited?: boolean;
  timeCountdownToClose?: number;
  employeesDailySalesReport: IBaseDailySalesReportEntry[];
  deliveryDailySalesReport?: IBaseDailySalesReportEntry;
  selfOrderingSalesReport: ISelfOrderingDailySalesReport[];
  businessId: Types.ObjectId;
  businessPaymentMethods?: IPaymentMethod[];
  dailyTotalSalesBeforeAdjustments?: number;
  dailyNetPaidAmount?: number;
  dailyTipsReceived?: number;
  dailyCostOfGoodsSold?: number;
  dailyProfit?: number;
  dailyCustomersServed?: number;
  dailyAverageCustomerExpenditure?: number;
  dailySoldGoods?: IGoodsReduced[];
  dailyVoidedGoods?: IGoodsReduced[];
  dailyInvitedGoods?: IGoodsReduced[];
  dailyTotalVoidValue?: number;
  dailyTotalInvitedValue?: number;
  dailyPosSystemCommission?: number;
  dailyTaxAmount?: number;
  dailyRecordedTax?: number;
  dailyRecordedTaxAmount?: number;
  dailyTipTaxAmount?: number;
  dailyTaxByCategory?: ITaxCategoryValue[];
  dailyRecordedTaxByCategory?: ITaxCategoryValue[];
  dailyTaxBreakdown?: ITaxCategoryValue[];
  dailyManualDiscountValue?: number;
  dailyTotalManualDiscountValue?: number;
  dailyTotalManualDiscount?: number;
  dailyManualDiscountValueByReason?: IReasonValue[];
  dailyManualDiscountByReason?: IReasonValue[];
  deleted?: boolean;
  deletedAt?: Date;
  deletedBy?: Types.ObjectId;
}