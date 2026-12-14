import { ClientSession, Types } from "mongoose";
import type {
  IActorDailySalesReport,
  IGoodsReduced,
  IReasonValue,
} from "restaurant-pos-packages/interfaces/IDailySalesReport";
import type { IPaymentMethod } from "restaurant-pos-packages/interfaces/IPaymentMethod";
import DailySalesReport from "../models/dailySalesReport.ts";

export type ReportTargetBucket =
  | "employeesDailySalesReport"
  | "deliveryDailySalesReport"
  | "selfOrderingSalesReport";

type FinalStatus = "Paid" | "Void" | "Invitation" | "Cancel";

export interface FinalizationOrderPayload {
  billingStatus: FinalStatus;
  orderGrossPrice?: number;
  orderNetPrice?: number;
  orderTips?: number;
  orderCostPrice?: number;
  paymentMethod?: IPaymentMethod[];
  goods?: IGoodsReduced[];
  /** Operational-reason code for a void or invitation. Not stored for Paid. */
  reasonCode?: string;
  /** The line was already posted as Paid, so a void or invitation reverses that posting. */
  previouslySettled?: boolean;
}

export interface FinalizationAttributionContext {
  userId: Types.ObjectId;
  employeeOnDuty?: boolean;
  salesPointType?: string;
  salesPointId?: Types.ObjectId;
}

export interface ApplyOrderFinalizationToActorReportInput {
  businessId: Types.ObjectId;
  dailyReferenceNumber: number;
  order: FinalizationOrderPayload;
  targetBucket: ReportTargetBucket;
  attribution: FinalizationAttributionContext;
  session?: ClientSession;
}

const toNumber = (value?: number): number => (typeof value === "number" ? value : 0);

const addPaymentMethods = (
  base: IPaymentMethod[] | undefined,
  delta: IPaymentMethod[] | undefined,
): IPaymentMethod[] | undefined => {
  if (!Array.isArray(delta) || delta.length === 0) return base;

  const merged = new Map<string, IPaymentMethod>();
  (base ?? []).forEach((pm) => {
    const key = `${pm.paymentMethodType}:${pm.methodBranch}`;
    merged.set(key, { ...pm });
  });

  delta.forEach((pm) => {
    const key = `${pm.paymentMethodType}:${pm.methodBranch}`;
    const current = merged.get(key);
    if (!current) {
      merged.set(key, {
        paymentMethodType: pm.paymentMethodType,
        methodBranch: pm.methodBranch,
        methodSalesTotal: toNumber(pm.methodSalesTotal),
      });
      return;
    }
    current.methodSalesTotal =
      toNumber(current.methodSalesTotal) + toNumber(pm.methodSalesTotal);
    merged.set(key, current);
  });

  return Array.from(merged.values());
};

const addGoods = (
  base: IGoodsReduced[] | undefined,
  delta: IGoodsReduced[] | undefined,
): IGoodsReduced[] | undefined => {
  if (!Array.isArray(delta) || delta.length === 0) return base;

  const merged = new Map<string, IGoodsReduced>();
  (base ?? []).forEach((good) => {
    merged.set(String(good.businessGoodId), { ...good });
  });

  delta.forEach((good) => {
    const key = String(good.businessGoodId);
    const current = merged.get(key);
    if (!current) {
      merged.set(key, {
        businessGoodId: good.businessGoodId,
        quantity: toNumber(good.quantity),
        totalPrice: toNumber(good.totalPrice),
        totalCostPrice: toNumber(good.totalCostPrice),
      });
      return;
    }

    current.quantity = toNumber(current.quantity) + toNumber(good.quantity);
    current.totalPrice = toNumber(current.totalPrice) + toNumber(good.totalPrice);
    current.totalCostPrice =
      toNumber(current.totalCostPrice) + toNumber(good.totalCostPrice);
    merged.set(key, current);
  });

  return Array.from(merged.values());
};

const buildEmptyActorRow = (
  attribution: FinalizationAttributionContext,
  targetBucket: ReportTargetBucket,
): IActorDailySalesReport & { salesPointId?: Types.ObjectId } => {
  const row: IActorDailySalesReport & { salesPointId?: Types.ObjectId } = {
    userId: attribution.userId,
    totalSalesBeforeAdjustments: 0,
    totalNetPaidAmount: 0,
    totalTipsReceived: 0,
    totalCostOfGoodsSold: 0,
    totalVoidValue: 0,
    totalInvitedValue: 0,
    employeePaymentMethods: [],
    soldGoods: [],
    voidedGoods: [],
    invitedGoods: [],
  };

  if (targetBucket === "selfOrderingSalesReport" && attribution.salesPointId) {
    row.salesPointId = attribution.salesPointId;
  }

  return row;
};

const addReasonValue = (
  base: IReasonValue[] | undefined,
  reasonCode: string | undefined,
  totalValue: number,
): IReasonValue[] | undefined => {
  if (!reasonCode) return base;
  const merged = new Map<string, number>();
  (base ?? []).forEach((entry) => {
    merged.set(entry.reasonCode, toNumber(entry.totalValue));
  });
  merged.set(reasonCode, toNumber(merged.get(reasonCode)) + totalValue);
  return [...merged.entries()].map(([code, value]) => ({
    reasonCode: code,
    totalValue: value,
  }));
};

const subtractGoods = (
  base: IGoodsReduced[] | undefined,
  delta: IGoodsReduced[] | undefined,
): IGoodsReduced[] | undefined => {
  if (!Array.isArray(delta) || delta.length === 0) return base;
  const merged = new Map<string, IGoodsReduced>();
  (base ?? []).forEach((good) => {
    merged.set(String(good.businessGoodId), { ...good });
  });

  delta.forEach((good) => {
    const current = merged.get(String(good.businessGoodId));
    if (!current) return;
    current.quantity = toNumber(current.quantity) - toNumber(good.quantity);
    if (
      typeof current.totalPrice === "number" &&
      typeof good.totalPrice === "number"
    ) {
      current.totalPrice = current.totalPrice - good.totalPrice;
    }
    if (
      typeof current.totalCostPrice === "number" &&
      typeof good.totalCostPrice === "number"
    ) {
      current.totalCostPrice = current.totalCostPrice - good.totalCostPrice;
    }
    if (current.quantity <= 0) merged.delete(String(good.businessGoodId));
  });

  const rows = Array.from(merged.values());
  return rows.length > 0 ? rows : undefined;
};

const subtractPaymentMethods = (
  base: IPaymentMethod[] | undefined,
  delta: IPaymentMethod[] | undefined,
): IPaymentMethod[] | undefined => {
  if (!Array.isArray(delta) || delta.length === 0) return base;
  const merged = new Map<string, IPaymentMethod>();
  (base ?? []).forEach((pm) => {
    merged.set(`${pm.paymentMethodType}:${pm.methodBranch}`, { ...pm });
  });
  delta.forEach((pm) => {
    const key = `${pm.paymentMethodType}:${pm.methodBranch}`;
    const current = merged.get(key);
    if (!current) return;
    current.methodSalesTotal =
      toNumber(current.methodSalesTotal) - toNumber(pm.methodSalesTotal);
    if (toNumber(current.methodSalesTotal) <= 0) merged.delete(key);
  });
  const rows = Array.from(merged.values());
  return rows.length > 0 ? rows : undefined;
};

const recordUncharged = (
  row: IActorDailySalesReport,
  order: FinalizationOrderPayload,
  kind: "Void" | "Invitation",
  goodsTotalPrice: number,
  gross: number,
  net: number,
  tips: number,
  cost: number,
): void => {
  const goods = order.goods ?? [];
  if (kind === "Void") {
    row.voidedGoods = addGoods(row.voidedGoods, goods);
    row.totalVoidValue = toNumber(row.totalVoidValue) + goodsTotalPrice;
    row.voidValueByReason = addReasonValue(
      row.voidValueByReason,
      order.reasonCode,
      goodsTotalPrice,
    );
  } else {
    row.invitedGoods = addGoods(row.invitedGoods, goods);
    row.totalInvitedValue = toNumber(row.totalInvitedValue) + goodsTotalPrice;
    row.invitedValueByReason = addReasonValue(
      row.invitedValueByReason,
      order.reasonCode,
      goodsTotalPrice,
    );
  }

  if (order.previouslySettled) {
    row.totalSalesBeforeAdjustments =
      toNumber(row.totalSalesBeforeAdjustments) - gross;
    row.totalNetPaidAmount = toNumber(row.totalNetPaidAmount) - net;
    row.totalTipsReceived = toNumber(row.totalTipsReceived) - tips;
    row.soldGoods = subtractGoods(row.soldGoods, goods);
    row.employeePaymentMethods = subtractPaymentMethods(
      row.employeePaymentMethods,
      order.paymentMethod,
    );
    return;
  }

  row.totalCostOfGoodsSold = toNumber(row.totalCostOfGoodsSold) + cost;
};

const applyStatusDelta = (
  row: IActorDailySalesReport,
  order: FinalizationOrderPayload,
): void => {
  const gross = toNumber(order.orderGrossPrice);
  const net = toNumber(order.orderNetPrice);
  const tips = toNumber(order.orderTips);
  const cost = toNumber(order.orderCostPrice);
  const goods = order.goods ?? [];
  const goodsTotalPrice = goods.reduce(
    (sum, current) => sum + toNumber(current.totalPrice),
    0,
  );

  switch (order.billingStatus) {
    case "Paid":
      row.employeePaymentMethods = addPaymentMethods(
        row.employeePaymentMethods,
        order.paymentMethod,
      );
      row.soldGoods = addGoods(row.soldGoods, goods);
      row.totalSalesBeforeAdjustments =
        toNumber(row.totalSalesBeforeAdjustments) + gross;
      row.totalNetPaidAmount = toNumber(row.totalNetPaidAmount) + net;
      row.totalTipsReceived = toNumber(row.totalTipsReceived) + tips;
      row.totalCostOfGoodsSold = toNumber(row.totalCostOfGoodsSold) + cost;
      return;
    case "Void":
      recordUncharged(
        row,
        order,
        "Void",
        goodsTotalPrice,
        gross,
        net,
        tips,
        cost,
      );
      return;
    case "Invitation":
      recordUncharged(
        row,
        order,
        "Invitation",
        goodsTotalPrice,
        gross,
        net,
        tips,
        cost,
      );
      return;
    case "Cancel":
      return;
  }
};

const resolveRowIndex = (
  rows: Array<IActorDailySalesReport & { salesPointId?: Types.ObjectId }>,
  input: {
    targetBucket: ReportTargetBucket;
    attribution: FinalizationAttributionContext;
  },
): number => {
  if (input.targetBucket === "selfOrderingSalesReport") {
    return rows.findIndex(
      (row) =>
        String(row.userId) === String(input.attribution.userId) &&
        String(row.salesPointId) === String(input.attribution.salesPointId),
    );
  }

  return rows.findIndex(
    (row) => String(row.userId) === String(input.attribution.userId),
  );
};

const applyOrderFinalizationToActorReport = async (
  input: ApplyOrderFinalizationToActorReportInput,
): Promise<{ applied: boolean; reason?: string }> => {
  if (
    input.targetBucket === "selfOrderingSalesReport" &&
    !input.attribution.salesPointId
  ) {
    return {
      applied: false,
      reason: "salesPointId is required for selfOrderingSalesReport bucket.",
    };
  }

  if (input.order.billingStatus === "Cancel") {
    return { applied: false, reason: "Cancel is excluded by policy." };
  }

  const report = await DailySalesReport.findOne(
    {
      businessId: input.businessId,
      dailyReferenceNumber: input.dailyReferenceNumber,
    },
    undefined,
    { session: input.session },
  );

  if (!report) {
    return { applied: false, reason: "Daily report not found." };
  }

  if (input.targetBucket === "deliveryDailySalesReport") {
    const baseRow =
      (report.deliveryDailySalesReport as IActorDailySalesReport | undefined) ??
      buildEmptyActorRow(input.attribution, input.targetBucket);
    applyStatusDelta(baseRow, input.order);
    report.deliveryDailySalesReport = baseRow;
    await report.save({ session: input.session });
    return { applied: true };
  }

  const bucketRows = (
    report[input.targetBucket] as Array<
      IActorDailySalesReport & { salesPointId?: Types.ObjectId }
    > | undefined
  ) ?? [];

  const rowIndex = resolveRowIndex(bucketRows, input);
  const targetRow =
    rowIndex >= 0
      ? bucketRows[rowIndex]
      : buildEmptyActorRow(input.attribution, input.targetBucket);

  applyStatusDelta(targetRow, input.order);

  if (rowIndex >= 0) {
    bucketRows[rowIndex] = targetRow;
  } else {
    bucketRows.push(targetRow);
  }

  report[input.targetBucket] = bucketRows;
  await report.save({ session: input.session });

  return { applied: true };
};

export interface ReverseSettledOrderInput {
  businessId: Types.ObjectId;
  dailyReferenceNumber: number;
  order: Omit<
    FinalizationOrderPayload,
    "billingStatus" | "reasonCode" | "previouslySettled"
  >;
  targetBucket: ReportTargetBucket;
  attribution: FinalizationAttributionContext;
  session?: ClientSession;
}

/** Take a settled line back out of the actor report. Nothing is recorded as void or invitation. */
const subtractSettled = (
  row: IActorDailySalesReport,
  order: ReverseSettledOrderInput["order"],
): void => {
  row.totalSalesBeforeAdjustments =
    toNumber(row.totalSalesBeforeAdjustments) - toNumber(order.orderGrossPrice);
  row.totalNetPaidAmount =
    toNumber(row.totalNetPaidAmount) - toNumber(order.orderNetPrice);
  row.totalTipsReceived =
    toNumber(row.totalTipsReceived) - toNumber(order.orderTips);
  row.totalCostOfGoodsSold =
    toNumber(row.totalCostOfGoodsSold) - toNumber(order.orderCostPrice);
  row.soldGoods = subtractGoods(row.soldGoods, order.goods);
  row.employeePaymentMethods = subtractPaymentMethods(
    row.employeePaymentMethods,
    order.paymentMethod,
  );
};

/**
 * Remove one settled order from reporting.
 *
 * A missing daily report is reported back so the caller can treat "never
 * posted" as nothing to undo. A missing actor row is the same: no negative
 * bucket is created.
 */
export async function reverseSettledOrderOnActorReport(
  input: ReverseSettledOrderInput,
): Promise<{ applied: boolean; reason?: string }> {
  if (
    input.targetBucket === "selfOrderingSalesReport" &&
    !input.attribution.salesPointId
  ) {
    return {
      applied: false,
      reason: "salesPointId is required for selfOrderingSalesReport bucket.",
    };
  }

  const report = await DailySalesReport.findOne(
    {
      businessId: input.businessId,
      dailyReferenceNumber: input.dailyReferenceNumber,
    },
    undefined,
    { session: input.session },
  );
  if (!report) {
    return { applied: false, reason: "Daily report not found." };
  }

  if (input.targetBucket === "deliveryDailySalesReport") {
    const baseRow = report.deliveryDailySalesReport as
      | IActorDailySalesReport
      | undefined;
    if (!baseRow) return { applied: true };
    subtractSettled(baseRow, input.order);
    report.deliveryDailySalesReport = baseRow;
    await report.save({ session: input.session });
    return { applied: true };
  }

  const bucketRows = (
    report[input.targetBucket] as Array<
      IActorDailySalesReport & { salesPointId?: Types.ObjectId }
    > | undefined
  ) ?? [];
  const rowIndex = resolveRowIndex(bucketRows, input);
  if (rowIndex < 0) return { applied: true };

  subtractSettled(bucketRows[rowIndex], input.order);
  report[input.targetBucket] = bucketRows;
  await report.save({ session: input.session });
  return { applied: true };
}

export default applyOrderFinalizationToActorReport;
