/**
 * Pure accumulation helpers for the derived daily sales report projection.
 * Money stays unrounded until a bucket is finalized to the business currency.
 */
import { Types } from "mongoose";
import { taxCategoriesEnums } from "restaurant-pos-packages/enums";
import type {
  IBaseDailySalesReportEntry,
  IGoodsReduced,
  IReasonValue,
  ITaxCategoryValue,
} from "restaurant-pos-packages/interfaces/IDailySalesReport";
import type { IPaymentMethod } from "restaurant-pos-packages/interfaces/IPaymentMethod";
import { roundToMinorUnit } from "../payments/billBalance.ts";

export interface BucketAccumulator {
  userId: Types.ObjectId;
  salesPointId?: Types.ObjectId;
  hasOpenSalesInstances: boolean;
  paymentMethods: Map<string, IPaymentMethod>;
  grossSales: number;
  netPaid: number;
  tips: number;
  tipTax: number;
  cogs: number;
  covers: number;
  soldGoods: Map<string, IGoodsReduced>;
  voidedGoods: Map<string, IGoodsReduced>;
  invitedGoods: Map<string, IGoodsReduced>;
  voidValue: number;
  invitedValue: number;
  voidReasons: Map<string, number>;
  invitedReasons: Map<string, number>;
  recordedTax: number;
  taxByCategory: Map<string, ITaxCategoryValue>;
  manualDiscountValue: number;
  manualDiscountReasons: Map<string, number>;
}

export const toNumber = (value?: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

const paymentMethodKey = (method: IPaymentMethod): string =>
  `${method.paymentMethodType}:${method.methodBranch}`;

export const addPaymentMethods = (
  target: Map<string, IPaymentMethod>,
  methods: IPaymentMethod[] | undefined,
): void => {
  for (const method of methods ?? []) {
    if (!method) continue;
    const key = paymentMethodKey(method);
    const current = target.get(key);
    const amount = toNumber(method.methodSalesTotal);
    if (current) {
      current.methodSalesTotal = toNumber(current.methodSalesTotal) + amount;
    } else {
      target.set(key, {
        paymentMethodType: method.paymentMethodType,
        methodBranch: method.methodBranch,
        methodSalesTotal: amount,
      });
    }
  }
};

export const addGoods = (
  target: Map<string, IGoodsReduced>,
  goods: IGoodsReduced[],
): void => {
  for (const good of goods) {
    const key = String(good.businessGoodId);
    const current = target.get(key);
    if (current) {
      current.quantity = toNumber(current.quantity) + toNumber(good.quantity);
      current.totalPrice =
        toNumber(current.totalPrice) + toNumber(good.totalPrice);
      current.totalCostPrice =
        toNumber(current.totalCostPrice) + toNumber(good.totalCostPrice);
    } else {
      target.set(key, {
        businessGoodId: good.businessGoodId,
        quantity: toNumber(good.quantity),
        totalPrice: toNumber(good.totalPrice),
        totalCostPrice: toNumber(good.totalCostPrice),
      });
    }
  }
};

export const addReason = (
  target: Map<string, number>,
  reasonCode: string | undefined,
  value: number,
): void => {
  if (!reasonCode) return;
  target.set(reasonCode, toNumber(target.get(reasonCode)) + value);
};

export const addTaxCategory = (
  target: Map<string, ITaxCategoryValue>,
  share: ITaxCategoryValue,
): void => {
  const category = share.category;
  const existing = target.get(category);
  if (existing) {
    existing.taxableAmount =
      toNumber(existing.taxableAmount) + toNumber(share.taxableAmount);
    existing.taxAmount =
      toNumber(existing.taxAmount) + toNumber(share.taxAmount);
    if (share.ratePercent !== undefined) {
      existing.ratePercent = share.ratePercent;
    }
    return;
  }
  target.set(category, {
    category,
    ratePercent: share.ratePercent,
    taxableAmount: toNumber(share.taxableAmount),
    taxAmount: toNumber(share.taxAmount),
  });
};

export const newBucket = (
  userId: Types.ObjectId,
  salesPointId?: Types.ObjectId,
): BucketAccumulator => ({
  userId,
  salesPointId,
  hasOpenSalesInstances: false,
  paymentMethods: new Map(),
  grossSales: 0,
  netPaid: 0,
  tips: 0,
  tipTax: 0,
  cogs: 0,
  covers: 0,
  soldGoods: new Map(),
  voidedGoods: new Map(),
  invitedGoods: new Map(),
  voidValue: 0,
  invitedValue: 0,
  voidReasons: new Map(),
  invitedReasons: new Map(),
  recordedTax: 0,
  taxByCategory: new Map(),
  manualDiscountValue: 0,
  manualDiscountReasons: new Map(),
});

export const reasonRows = (
  reasons: Map<string, number>,
  currency: string,
): IReasonValue[] | undefined => {
  const rows = [...reasons.entries()]
    .filter(([, value]) => Math.abs(value) > 0)
    .map(([reasonCode, totalValue]) => ({
      reasonCode,
      totalValue: roundToMinorUnit(totalValue, currency),
    }));
  return rows.length > 0 ? rows : undefined;
};

export const taxRows = (
  categories: Map<string, ITaxCategoryValue>,
  currency: string,
): ITaxCategoryValue[] | undefined => {
  const orderIndex = (category: string): number => {
    const index = (taxCategoriesEnums as readonly string[]).indexOf(category);
    return index === -1 ? taxCategoriesEnums.length : index;
  };
  const rows = [...categories.values()]
    .filter((entry) => Math.abs(toNumber(entry.taxAmount)) > 0)
    .sort((a, b) => orderIndex(a.category) - orderIndex(b.category))
    .map((entry) => ({
      category: entry.category,
      ratePercent: entry.ratePercent,
      taxableAmount: roundToMinorUnit(
        toNumber(entry.taxableAmount),
        currency,
      ),
      taxAmount: roundToMinorUnit(toNumber(entry.taxAmount), currency),
    }));
  return rows.length > 0 ? rows : undefined;
};

export const goodsRows = (
  goods: Map<string, IGoodsReduced>,
  currency: string,
): IGoodsReduced[] | undefined => {
  const rows = [...goods.values()].map((good) => ({
    businessGoodId: good.businessGoodId,
    quantity: toNumber(good.quantity),
    totalPrice: roundToMinorUnit(toNumber(good.totalPrice), currency),
    totalCostPrice: roundToMinorUnit(toNumber(good.totalCostPrice), currency),
  }));
  return rows.length > 0 ? rows : undefined;
};

export const finalizeBucket = (
  bucket: BucketAccumulator,
  currency: string,
): IBaseDailySalesReportEntry & { salesPointId?: Types.ObjectId } => {
  const netPaid = roundToMinorUnit(bucket.netPaid, currency);
  const cogs = roundToMinorUnit(bucket.cogs, currency);
  const taxes = taxRows(bucket.taxByCategory, currency);
  const row: IBaseDailySalesReportEntry & { salesPointId?: Types.ObjectId } = {
    userId: bucket.userId,
    hasOpenSalesInstances: bucket.hasOpenSalesInstances,
    employeePaymentMethods:
      bucket.paymentMethods.size > 0
        ? [...bucket.paymentMethods.values()].map((method) => ({
            ...method,
            methodSalesTotal: roundToMinorUnit(
              method.methodSalesTotal,
              currency,
            ),
          }))
        : undefined,
    totalSalesBeforeAdjustments: roundToMinorUnit(
      bucket.grossSales,
      currency,
    ),
    totalNetPaidAmount: netPaid,
    totalTipsReceived: roundToMinorUnit(bucket.tips, currency),
    totalCostOfGoodsSold: cogs,
    totalCustomersServed: bucket.covers,
    averageCustomerExpenditure:
      bucket.covers > 0 ? netPaid / bucket.covers : 0,
    soldGoods: goodsRows(bucket.soldGoods, currency),
    voidedGoods: goodsRows(bucket.voidedGoods, currency),
    invitedGoods: goodsRows(bucket.invitedGoods, currency),
    totalVoidValue: roundToMinorUnit(bucket.voidValue, currency),
    totalInvitedValue: roundToMinorUnit(bucket.invitedValue, currency),
    voidValueByReason: reasonRows(bucket.voidReasons, currency),
    invitedValueByReason: reasonRows(bucket.invitedReasons, currency),
    totalTaxAmount: roundToMinorUnit(bucket.recordedTax, currency),
    totalTipTaxAmount: roundToMinorUnit(bucket.tipTax, currency),
    taxByCategory: taxes,
    totalManualDiscountValue: roundToMinorUnit(
      bucket.manualDiscountValue,
      currency,
    ),
    manualDiscountValueByReason: reasonRows(
      bucket.manualDiscountReasons,
      currency,
    ),
  };
  if (bucket.salesPointId) row.salesPointId = bucket.salesPointId;
  return row;
};

export const hasActivity = (bucket: BucketAccumulator): boolean =>
  bucket.paymentMethods.size > 0 ||
  bucket.grossSales !== 0 ||
  bucket.netPaid !== 0 ||
  bucket.tips !== 0 ||
  bucket.cogs !== 0 ||
  bucket.covers !== 0 ||
  bucket.soldGoods.size > 0 ||
  bucket.voidedGoods.size > 0 ||
  bucket.invitedGoods.size > 0 ||
  bucket.voidValue !== 0 ||
  bucket.invitedValue !== 0 ||
  bucket.recordedTax !== 0 ||
  bucket.manualDiscountValue !== 0;
