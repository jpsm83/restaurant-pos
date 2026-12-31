/**
 * Derive one work day's daily sales report from its source records.
 *
 * Scope is the report's non-deleted sales instances; committed orders only
 * count once they reach a final billing state, and recorded Payments count the
 * moment they are recorded. Payment-derived money attributes to the employee
 * who took the payment; order-derived figures attribute to the employee who
 * added the order; covers follow the tab's responsible employee. The builder
 * never recalculates stamped tax from current rates.
 */
import { Types, type ClientSession } from "mongoose";
import {
  taxCategoriesEnums,
  type GoodsTaxCategory,
  type RecordablePaymentMethodType,
} from "restaurant-pos-packages/enums";
import type {
  IBaseDailySalesReportEntry,
  IGoodsReduced,
  IReasonValue,
  ISelfOrderingDailySalesReport,
  ITaxCategoryValue,
} from "restaurant-pos-packages/interfaces/IDailySalesReport";
import type { IPaymentMethod } from "restaurant-pos-packages/interfaces/IPaymentMethod";
import type {
  IOrderComponent,
  IOrderTaxBreakdownShare,
} from "restaurant-pos-packages/interfaces/IOrder";
import { resolveBaseCommissionPercent } from "restaurant-pos-packages/utils/subscriptionCatalogue";

import { loadBusinessGoodsByIds } from "../businessGoods/loadBusinessGoodsByIds.ts";
import Order from "../models/order.ts";
import Payment from "../models/payment.ts";
import SalesInstance from "../models/salesInstance.ts";
import SalesPoint from "../models/salesPoint.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { resolveBusinessOwnerSubscription } from "../owners/businessOwnerSubscription.ts";
import { roundToMinorUnit } from "../payments/billBalance.ts";
import {
  loadSettlementTaxContext,
  stampedOrderTaxBreakdown,
  type SettlementTaxContext,
  type StampedOrderForTax,
} from "../payments/settlementTax.ts";
import { orderReportLines } from "./orderReportLines.ts";

const FINAL_BILLING = ["Paid", "Void", "Invitation"] as const;
type FinalBilling = (typeof FINAL_BILLING)[number];

type OrderChannel = "employee" | "delivery" | "selfOrdering";

export interface DailyReportBuildInput {
  businessId: Types.ObjectId;
  reportId?: Types.ObjectId;
  workDay?: string;
  dailyReferenceNumber?: number;
  /** Existing report identity when refreshing; workDay/reference may sit on it. */
  report?: { workDay?: string; dailyReferenceNumber?: number };
  session?: ClientSession | null;
}

export interface DailySalesReportProjection {
  employeesDailySalesReport: IBaseDailySalesReportEntry[];
  deliveryDailySalesReport?: IBaseDailySalesReportEntry;
  selfOrderingSalesReport?: ISelfOrderingDailySalesReport[];
  businessPaymentMethods?: IPaymentMethod[];
  dailyTotalSalesBeforeAdjustments: number;
  dailyNetPaidAmount: number;
  dailyTipsReceived: number;
  dailyCostOfGoodsSold: number;
  dailyProfit: number;
  dailyCustomersServed: number;
  dailyAverageCustomerExpenditure: number;
  dailySoldGoods?: IGoodsReduced[];
  dailyVoidedGoods?: IGoodsReduced[];
  dailyInvitedGoods?: IGoodsReduced[];
  dailyTotalVoidValue: number;
  dailyTotalInvitedValue: number;
  dailyPosSystemCommission: number;
  dailyTaxAmount: number;
  dailyRecordedTax: number;
  dailyRecordedTaxAmount: number;
  dailyTipTaxAmount: number;
  dailyTaxByCategory?: ITaxCategoryValue[];
  dailyRecordedTaxByCategory?: ITaxCategoryValue[];
  dailyTaxBreakdown?: ITaxCategoryValue[];
  dailyManualDiscountValue: number;
  dailyTotalManualDiscountValue: number;
  dailyTotalManualDiscount: number;
  dailyManualDiscountValueByReason?: IReasonValue[];
  dailyManualDiscountByReason?: IReasonValue[];
}

interface InstanceRow {
  _id: Types.ObjectId;
  businessId?: Types.ObjectId;
  salesPointId: Types.ObjectId;
  dailyReferenceNumber?: number;
  workDay?: string;
  guests?: number;
  salesInstanceStatus?: string;
  openedByUserId?: Types.ObjectId;
  openedAsRole?: string;
  responsibleByUserId?: Types.ObjectId;
}

interface OrderRow {
  _id: Types.ObjectId;
  salesInstanceId: Types.ObjectId;
  businessId: Types.ObjectId;
  dailyReferenceNumber: number;
  billingStatus?: string;
  orderStatus?: string;
  orderGrossPrice?: number;
  orderNetPrice?: number;
  orderCostPrice?: number;
  orderTips?: number;
  paymentMethod?: IPaymentMethod[];
  businessGoodId: Types.ObjectId;
  addOns?: Types.ObjectId[];
  components?: IOrderComponent[];
  createdByUserId?: Types.ObjectId;
  createdAsRole?: string;
  billingReasonCode?: string;
  discountPercentage?: number;
  orderTaxAmount?: number;
  orderTaxBreakdown?: IOrderTaxBreakdownShare[];
  orderTipTaxAmount?: number;
}

interface PaymentRow {
  _id: Types.ObjectId;
  salesInstanceId: Types.ObjectId;
  paymentMethodType: RecordablePaymentMethodType;
  methodBranch: string;
  amount: number;
  tipAmount?: number;
  tipTaxAmount?: number;
  takenByUserId: Types.ObjectId;
}

interface SalesPointRow {
  _id: Types.ObjectId;
  salesPointType?: string;
  selfOrdering?: boolean;
}

interface BucketAccumulator {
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

const toNumber = (value?: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

const paymentMethodKey = (method: IPaymentMethod): string =>
  `${method.paymentMethodType}:${method.methodBranch}`;

const addPaymentMethods = (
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

const addGoods = (
  target: Map<string, IGoodsReduced>,
  goods: IGoodsReduced[],
): void => {
  for (const good of goods) {
    const key = String(good.businessGoodId);
    const current = target.get(key);
    if (current) {
      current.quantity = toNumber(current.quantity) + toNumber(good.quantity);
      current.totalPrice = toNumber(current.totalPrice) + toNumber(good.totalPrice);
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

const addReason = (
  target: Map<string, number>,
  reasonCode: string | undefined,
  value: number,
): void => {
  if (!reasonCode || value === 0) return;
  target.set(reasonCode, toNumber(target.get(reasonCode)) + value);
};

const addTaxCategory = (
  target: Map<string, ITaxCategoryValue>,
  share: ITaxCategoryValue,
): void => {
  const category = share.category;
  const existing = target.get(category);
  if (existing) {
    existing.taxableAmount =
      toNumber(existing.taxableAmount) + toNumber(share.taxableAmount);
    existing.taxAmount = toNumber(existing.taxAmount) + toNumber(share.taxAmount);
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

const newBucket = (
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

const round = (value: number, currency: string): number =>
  roundToMinorUnit(value, currency);

const reasonRows = (
  reasons: Map<string, number>,
  currency: string,
): IReasonValue[] | undefined => {
  const rows = [...reasons.entries()]
    .filter(([, value]) => Math.abs(value) > 0)
    .map(([reasonCode, totalValue]) => ({
      reasonCode,
      totalValue: round(totalValue, currency),
    }));
  return rows.length > 0 ? rows : undefined;
};

const taxRows = (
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
      taxableAmount: round(toNumber(entry.taxableAmount), currency),
      taxAmount: round(toNumber(entry.taxAmount), currency),
    }));
  return rows.length > 0 ? rows : undefined;
};

const goodsRows = (
  goods: Map<string, IGoodsReduced>,
  currency: string,
): IGoodsReduced[] | undefined => {
  const rows = [...goods.values()].map((good) => ({
    businessGoodId: good.businessGoodId,
    quantity: toNumber(good.quantity),
    totalPrice: round(toNumber(good.totalPrice), currency),
    totalCostPrice: round(toNumber(good.totalCostPrice), currency),
  }));
  return rows.length > 0 ? rows : undefined;
};

const finalizeBucket = (
  bucket: BucketAccumulator,
  currency: string,
): IBaseDailySalesReportEntry & { salesPointId?: Types.ObjectId } => {
  const netPaid = round(bucket.netPaid, currency);
  const cogs = round(bucket.cogs, currency);
  const taxes = taxRows(bucket.taxByCategory, currency);
  const row: IBaseDailySalesReportEntry & { salesPointId?: Types.ObjectId } = {
    userId: bucket.userId,
    hasOpenSalesInstances: bucket.hasOpenSalesInstances,
    employeePaymentMethods:
      bucket.paymentMethods.size > 0
        ? [...bucket.paymentMethods.values()].map((method) => ({
            ...method,
            methodSalesTotal: round(method.methodSalesTotal, currency),
          }))
        : undefined,
    totalSalesBeforeAdjustments: round(bucket.grossSales, currency),
    totalNetPaidAmount: netPaid,
    totalTipsReceived: round(bucket.tips, currency),
    totalCostOfGoodsSold: cogs,
    totalCustomersServed: bucket.covers,
    averageCustomerExpenditure:
      bucket.covers > 0 ? netPaid / bucket.covers : 0,
    soldGoods: goodsRows(bucket.soldGoods, currency),
    voidedGoods: goodsRows(bucket.voidedGoods, currency),
    invitedGoods: goodsRows(bucket.invitedGoods, currency),
    totalVoidValue: round(bucket.voidValue, currency),
    totalInvitedValue: round(bucket.invitedValue, currency),
    voidValueByReason: reasonRows(bucket.voidReasons, currency),
    invitedValueByReason: reasonRows(bucket.invitedReasons, currency),
    totalTaxAmount: round(bucket.recordedTax, currency),
    totalRecordedTax: round(bucket.recordedTax, currency),
    totalRecordedTaxAmount: round(bucket.recordedTax, currency),
    totalTipTaxAmount: round(bucket.tipTax, currency),
    taxByCategory: taxes,
    taxBreakdown: taxes,
    totalManualDiscountValue: round(bucket.manualDiscountValue, currency),
    totalManualDiscount: round(bucket.manualDiscountValue, currency),
    manualDiscountValueByReason: reasonRows(
      bucket.manualDiscountReasons,
      currency,
    ),
    manualDiscountByReason: reasonRows(
      bucket.manualDiscountReasons,
      currency,
    ),
  };
  if (bucket.salesPointId) row.salesPointId = bucket.salesPointId;
  return row;
};

const hasActivity = (bucket: BucketAccumulator): boolean =>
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

const withSession = <T extends { session(session: ClientSession): T }>(
  query: T,
  session?: ClientSession | null,
): T => (session ? query.session(session) : query);

const classifyInstance = (
  instance: InstanceRow,
  salesPoint: SalesPointRow | undefined,
): OrderChannel => {
  if (salesPoint?.salesPointType === "delivery") return "delivery";
  if (instance.openedAsRole === "customer") return "selfOrdering";
  return "employee";
};

const resolveActorForOrder = (
  order: OrderRow,
  instance: InstanceRow,
): Types.ObjectId | undefined =>
  order.createdByUserId ??
  instance.responsibleByUserId ??
  instance.openedByUserId;

const taxBreakdownForOrder = (
  order: OrderRow,
  goodCategoryById: ReadonlyMap<string, GoodsTaxCategory | undefined>,
  taxContext: SettlementTaxContext,
): { totalTax: number; categories: ITaxCategoryValue[] } | undefined => {
  if (order.orderTaxAmount === undefined && !order.orderTaxBreakdown?.length) {
    return undefined;
  }
  const stamped = stampedOrderTaxBreakdown(
    order as StampedOrderForTax,
    goodCategoryById,
    taxContext,
  );
  if (stamped) {
    return {
      totalTax: stamped.totalTax,
      categories: stamped.categories,
    };
  }
  if (order.orderTaxBreakdown?.length) {
    const categories = order.orderTaxBreakdown.map((share) => ({ ...share }));
    return {
      totalTax: categories.reduce(
        (sum, share) => sum + toNumber(share.taxAmount),
        0,
      ),
      categories,
    };
  }
  return {
    totalTax: toNumber(order.orderTaxAmount),
    categories: [],
  };
};

const chooseFirstActor = (
  instance: InstanceRow,
  orders: OrderRow[],
  payments: PaymentRow[],
): Types.ObjectId | undefined =>
  instance.responsibleByUserId ??
  instance.openedByUserId ??
  orders.find((order) => order.salesInstanceId.equals(instance._id))
    ?.createdByUserId ??
  payments.find((payment) => payment.salesInstanceId.equals(instance._id))
    ?.takenByUserId;

export async function buildDailySalesReport(
  input: DailyReportBuildInput,
): Promise<DailySalesReportProjection> {
  const session = input.session ?? undefined;
  const workDay = input.workDay ?? input.report?.workDay;
  const dailyReferenceNumber =
    input.dailyReferenceNumber ?? input.report?.dailyReferenceNumber;

  const instanceFilter: Record<string, unknown> = {
    businessId: input.businessId,
  };
  if (workDay) {
    instanceFilter.$or = [
      { workDay },
      ...(dailyReferenceNumber !== undefined
        ? [
            {
              workDay: { $exists: false },
              dailyReferenceNumber,
            },
          ]
        : []),
    ];
  } else if (dailyReferenceNumber !== undefined) {
    instanceFilter.dailyReferenceNumber = dailyReferenceNumber;
  }

  const instances = (await withSession(
    SalesInstance.find(withSoftDeleteFilter(instanceFilter))
      .select(
        "_id businessId salesPointId dailyReferenceNumber workDay guests salesInstanceStatus openedByUserId openedAsRole responsibleByUserId",
      )
      .lean(),
    session,
  )) as unknown as InstanceRow[];

  const instanceIds = instances.map((instance) => instance._id);
  const instanceById = new Map(instances.map((i) => [String(i._id), i]));

  let salesPoints: SalesPointRow[] = [];
  if (instances.length > 0) {
    const pointIds = [...new Set(instances.map((i) => String(i.salesPointId)))];
    salesPoints = (await withSession(
      SalesPoint.find({ _id: { $in: pointIds.map((id) => new Types.ObjectId(id)) } })
        .select("_id salesPointType selfOrdering")
        .lean(),
      session,
    )) as unknown as SalesPointRow[];
  }
  const salesPointById = new Map(salesPoints.map((p) => [String(p._id), p]));

  let orders: OrderRow[] = [];
  let payments: PaymentRow[] = [];
  if (instanceIds.length > 0) {
    orders = (await withSession(
      Order.find(
        withSoftDeleteFilter({
          salesInstanceId: { $in: instanceIds },
          orderStatus: { $ne: "Draft" },
          billingStatus: { $in: [...FINAL_BILLING] },
        }),
      )
        .select(
          "_id salesInstanceId businessId dailyReferenceNumber billingStatus orderStatus orderGrossPrice orderNetPrice orderCostPrice orderTips paymentMethod businessGoodId addOns components createdByUserId createdAsRole discountPercentage orderTaxAmount orderTaxBreakdown orderTipTaxAmount +billingReasonCode",
        )
        .lean(),
      session,
    )) as unknown as OrderRow[];

    payments = (await withSession(
      Payment.find(
        withSoftDeleteFilter({
          businessId: input.businessId,
          salesInstanceId: { $in: instanceIds },
        }),
      )
        .select(
          "_id salesInstanceId paymentMethodType methodBranch amount tipAmount tipTaxAmount takenByUserId",
        )
        .lean(),
      session,
    )) as unknown as PaymentRow[];
  }

  const taxContext = await loadSettlementTaxContext(input.businessId, session ?? null);
  const currency = taxContext.currency;

  const paidOrders = orders.filter((order) => order.billingStatus === "Paid");
  const goodIds = new Set<string>();
  for (const order of paidOrders) {
    if (order.orderTaxAmount === undefined && !order.orderTaxBreakdown?.length) {
      continue;
    }
    if (!order.orderTaxBreakdown?.length) {
      goodIds.add(String(order.businessGoodId));
      for (const component of order.components ?? []) {
        if (!component.taxCategory && component.businessGoodId) {
          goodIds.add(String(component.businessGoodId));
        }
      }
    }
  }
  const goods = await loadBusinessGoodsByIds<{ taxCategory?: GoodsTaxCategory }>(
    goodIds,
    "taxCategory",
    session ?? null,
  );
  const goodCategoryById = new Map(
    goods.map((good) => [String(good._id), good.taxCategory]),
  );

  const ordersByInstance = new Map<string, OrderRow[]>();
  for (const order of orders) {
    const key = String(order.salesInstanceId);
    const list = ordersByInstance.get(key) ?? [];
    list.push(order);
    ordersByInstance.set(key, list);
  }
  const paymentsByInstance = new Map<string, PaymentRow[]>();
  for (const payment of payments) {
    const key = String(payment.salesInstanceId);
    const list = paymentsByInstance.get(key) ?? [];
    list.push(payment);
    paymentsByInstance.set(key, list);
  }

  const employees = new Map<string, BucketAccumulator>();
  const selfOrdering = new Map<string, BucketAccumulator>();
  let delivery: BucketAccumulator | undefined;

  const getEmployeeBucket = (userId: Types.ObjectId): BucketAccumulator => {
    const key = String(userId);
    let bucket = employees.get(key);
    if (!bucket) {
      bucket = newBucket(userId);
      employees.set(key, bucket);
    }
    return bucket;
  };

  const getSelfOrderingBucket = (
    userId: Types.ObjectId,
    salesPointId: Types.ObjectId,
  ): BucketAccumulator => {
    const key = `${String(userId)}:${String(salesPointId)}`;
    let bucket = selfOrdering.get(key);
    if (!bucket) {
      bucket = newBucket(userId, salesPointId);
      selfOrdering.set(key, bucket);
    }
    return bucket;
  };

  const getChannelBucket = (
    channel: OrderChannel,
    userId: Types.ObjectId,
    salesPointId: Types.ObjectId,
  ): BucketAccumulator => {
    if (channel === "delivery") {
      delivery ??= newBucket(userId, salesPointId);
      return delivery;
    }
    if (channel === "selfOrdering") {
      return getSelfOrderingBucket(userId, salesPointId);
    }
    return getEmployeeBucket(userId);
  };

  const addTipTax = (
    bucket: BucketAccumulator,
    tipAmount: number,
    tipTax: number,
  ): void => {
    if (tipTax <= 0) return;
    bucket.tipTax += tipTax;
    bucket.recordedTax += tipTax;
    addTaxCategory(bucket.taxByCategory, {
      category: "Tip",
      ratePercent: taxContext.taxConfig.Tip,
      taxableAmount: tipAmount,
      taxAmount: tipTax,
    });
  };

  // Process order-derived figures and legacy-paid fallback attribution.
  for (const order of orders) {
    const instance = instanceById.get(String(order.salesInstanceId));
    if (!instance) continue;
    const salesPoint = salesPointById.get(String(instance.salesPointId));
    let channel = classifyInstance(instance, salesPoint);
    if (channel === "employee" && order.createdAsRole === "customer") {
      channel = "selfOrdering";
    }
    const userId = resolveActorForOrder(order, instance);
    if (!userId) continue;
    const bucket = getChannelBucket(channel, userId, instance.salesPointId);
    const billing = order.billingStatus as FinalBilling;
    const goodsLines = orderReportLines(order, true);

    if (billing === "Paid") {
      bucket.grossSales += toNumber(order.orderGrossPrice);
      bucket.cogs += toNumber(order.orderCostPrice);
      addGoods(bucket.soldGoods, goodsLines);

      const tax = taxBreakdownForOrder(
        order,
        goodCategoryById,
        taxContext,
      );
      if (tax) {
        bucket.recordedTax += tax.totalTax;
        for (const share of tax.categories) {
          addTaxCategory(bucket.taxByCategory, share);
        }
      }

      // A manual discount always carries its operational reason; a
      // promotion's server-derived percentage does not.
      if (
        order.discountPercentage !== undefined &&
        order.billingReasonCode !== undefined
      ) {
        const discountValue = Math.max(
          toNumber(order.orderGrossPrice) - toNumber(order.orderNetPrice),
          0,
        );
        bucket.manualDiscountValue += discountValue;
        addReason(
          bucket.manualDiscountReasons,
          order.billingReasonCode,
          discountValue,
        );
      }

      // Legacy self-service/delivery settlement has no Payment rows and
      // allocates money on the order; keep that readable until Phase 5.4
      // writes Payments on those channels. An order carrying its own legacy
      // allocation still contributes when the instance also has a Payment.
      const instancePayments =
        paymentsByInstance.get(String(instance._id)) ?? [];
      if (
        instancePayments.length === 0 ||
        order.paymentMethod !== undefined
      ) {
        bucket.netPaid += toNumber(order.orderNetPrice);
        bucket.tips += toNumber(order.orderTips);
        addPaymentMethods(bucket.paymentMethods, order.paymentMethod);
        addTipTax(
          bucket,
          toNumber(order.orderTips),
          toNumber(order.orderTipTaxAmount),
        );
      }
      continue;
    }

    if (billing === "Void") {
      const value = toNumber(order.orderGrossPrice);
      bucket.cogs += toNumber(order.orderCostPrice);
      addGoods(bucket.voidedGoods, goodsLines);
      bucket.voidValue += value;
      addReason(bucket.voidReasons, order.billingReasonCode, value);
      continue;
    }

    if (billing === "Invitation") {
      const value = toNumber(order.orderGrossPrice);
      bucket.cogs += toNumber(order.orderCostPrice);
      addGoods(bucket.invitedGoods, goodsLines);
      bucket.invitedValue += value;
      addReason(bucket.invitedReasons, order.billingReasonCode, value);
    }
  }

  // Process Payment-derived money. Payments count immediately even on open bills.
  for (const payment of payments) {
    const instance = instanceById.get(String(payment.salesInstanceId));
    if (!instance) continue;
    const salesPoint = salesPointById.get(String(instance.salesPointId));
    const channel = classifyInstance(instance, salesPoint);
    const userId = payment.takenByUserId;
    const bucket = getChannelBucket(channel, userId, instance.salesPointId);

    bucket.netPaid += toNumber(payment.amount);
    bucket.tips += toNumber(payment.tipAmount);
    addPaymentMethods(bucket.paymentMethods, [
      {
        paymentMethodType: payment.paymentMethodType,
        methodBranch: payment.methodBranch,
        methodSalesTotal: toNumber(payment.amount),
      },
    ]);
    addTipTax(
      bucket,
      toNumber(payment.tipAmount),
      toNumber(payment.tipTaxAmount),
    );
  }

  // Covers follow the tab's responsible employee (or channel identity).
  for (const instance of instances) {
    const guests = toNumber(instance.guests);
    const salesPoint = salesPointById.get(String(instance.salesPointId));
    const channel = classifyInstance(instance, salesPoint);
    const instanceOrders = ordersByInstance.get(String(instance._id)) ?? [];
    const instancePayments = paymentsByInstance.get(String(instance._id)) ?? [];
    const responsible =
      channel === "employee"
        ? instance.responsibleByUserId ?? instance.openedByUserId
        : chooseFirstActor(instance, instanceOrders, instancePayments);
    if (responsible) {
      const bucket = getChannelBucket(channel, responsible, instance.salesPointId);
      bucket.covers += guests;
      if (instance.salesInstanceStatus !== "Closed") {
        bucket.hasOpenSalesInstances = true;
      }
    }
  }

  const employeeRows = [...employees.values()]
    .filter(hasActivity)
    .map((bucket) => finalizeBucket(bucket, currency)) as IBaseDailySalesReportEntry[];
  const selfOrderingRows = [...selfOrdering.values()]
    .filter(hasActivity)
    .map((bucket) => finalizeBucket(bucket, currency)) as ISelfOrderingDailySalesReport[];
  const deliveryRow =
    delivery && hasActivity(delivery)
      ? finalizeBucket(delivery, currency)
      : undefined;

  const allRows: Array<IBaseDailySalesReportEntry & { salesPointId?: Types.ObjectId }> = [
    ...employeeRows,
    ...(deliveryRow ? [deliveryRow] : []),
    ...selfOrderingRows,
  ];

  const businessPaymentMethods = new Map<string, IPaymentMethod>();
  const soldGoods = new Map<string, IGoodsReduced>();
  const voidedGoods = new Map<string, IGoodsReduced>();
  const invitedGoods = new Map<string, IGoodsReduced>();
  const taxByCategory = new Map<string, ITaxCategoryValue>();
  const manualDiscountReasons = new Map<string, number>();
  let totalGross = 0;
  let totalNet = 0;
  let totalTips = 0;
  let totalCogs = 0;
  let totalVoid = 0;
  let totalInvited = 0;
  let totalTax = 0;
  let totalTipTax = 0;
  let totalManualDiscount = 0;

  for (const row of allRows) {
    addPaymentMethods(businessPaymentMethods, row.employeePaymentMethods);
    totalGross += toNumber(row.totalSalesBeforeAdjustments);
    totalNet += toNumber(row.totalNetPaidAmount);
    totalTips += toNumber(row.totalTipsReceived);
    totalCogs += toNumber(row.totalCostOfGoodsSold);
    totalVoid += toNumber(row.totalVoidValue);
    totalInvited += toNumber(row.totalInvitedValue);
    totalTax += toNumber(row.totalTaxAmount);
    totalTipTax += toNumber(row.totalTipTaxAmount);
    totalManualDiscount += toNumber(row.totalManualDiscountValue);
    addGoods(soldGoods, row.soldGoods ?? []);
    addGoods(voidedGoods, row.voidedGoods ?? []);
    addGoods(invitedGoods, row.invitedGoods ?? []);
    for (const share of row.taxByCategory ?? []) {
      addTaxCategory(taxByCategory, share);
    }
    for (const reason of row.manualDiscountValueByReason ?? []) {
      addReason(manualDiscountReasons, reason.reasonCode, reason.totalValue);
    }
  }

  const subscription = await resolveBusinessOwnerSubscription(input.businessId);
  const commissionRate = resolveBaseCommissionPercent(subscription);
  const commissionableSales = paidOrders.reduce(
    (sum, order) => sum + toNumber(order.orderNetPrice),
    0,
  );
  const dailyPosSystemCommission = round(
    commissionableSales * commissionRate,
    currency,
  );

  const totalCovers = instances.reduce(
    (sum, instance) => sum + toNumber(instance.guests),
    0,
  );
  const netPaid = round(totalNet, currency);
  const cogs = round(totalCogs, currency);
  const taxes = taxRows(taxByCategory, currency);
  const manualDiscountRows = reasonRows(manualDiscountReasons, currency);
  const soldGoodsRows = goodsRows(soldGoods, currency);
  const voidedGoodsRows = goodsRows(voidedGoods, currency);
  const invitedGoodsRows = goodsRows(invitedGoods, currency);

  return {
    employeesDailySalesReport: employeeRows,
    ...(deliveryRow ? { deliveryDailySalesReport: deliveryRow } : {}),
    ...(selfOrderingRows.length > 0
      ? { selfOrderingSalesReport: selfOrderingRows }
      : {}),
    ...(businessPaymentMethods.size > 0
      ? {
          businessPaymentMethods: [...businessPaymentMethods.values()].map(
            (method) => ({
              ...method,
              methodSalesTotal: round(method.methodSalesTotal, currency),
            }),
          ),
        }
      : {}),
    dailyTotalSalesBeforeAdjustments: round(totalGross, currency),
    dailyNetPaidAmount: netPaid,
    dailyTipsReceived: round(totalTips, currency),
    dailyCostOfGoodsSold: cogs,
    dailyProfit: round(netPaid - cogs, currency),
    dailyCustomersServed: totalCovers,
    dailyAverageCustomerExpenditure:
      totalCovers > 0 ? netPaid / totalCovers : 0,
    ...(soldGoodsRows ? { dailySoldGoods: soldGoodsRows } : {}),
    ...(voidedGoodsRows ? { dailyVoidedGoods: voidedGoodsRows } : {}),
    ...(invitedGoodsRows ? { dailyInvitedGoods: invitedGoodsRows } : {}),
    dailyTotalVoidValue: round(totalVoid, currency),
    dailyTotalInvitedValue: round(totalInvited, currency),
    dailyPosSystemCommission,
    dailyTaxAmount: round(totalTax, currency),
    dailyRecordedTax: round(totalTax, currency),
    dailyRecordedTaxAmount: round(totalTax, currency),
    dailyTipTaxAmount: round(totalTipTax, currency),
    ...(taxes ? { dailyTaxByCategory: taxes } : {}),
    ...(taxes ? { dailyRecordedTaxByCategory: taxes } : {}),
    ...(taxes ? { dailyTaxBreakdown: taxes } : {}),
    dailyManualDiscountValue: round(totalManualDiscount, currency),
    dailyTotalManualDiscountValue: round(totalManualDiscount, currency),
    dailyTotalManualDiscount: round(totalManualDiscount, currency),
    ...(manualDiscountRows
      ? {
          dailyManualDiscountValueByReason: manualDiscountRows,
          dailyManualDiscountByReason: manualDiscountRows,
        }
      : {}),
  };
}

export default buildDailySalesReport;
