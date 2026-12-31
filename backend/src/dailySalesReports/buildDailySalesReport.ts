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
} from "../payments/settlementTax.ts";
import {
  addGoods,
  addPaymentMethods,
  addReason,
  addTaxCategory,
  finalizeBucket,
  goodsRows,
  hasActivity,
  newBucket,
  reasonRows,
  taxRows,
  toNumber,
  type BucketAccumulator,
} from "./dailySalesReportBuckets.ts";
import { orderReportLines } from "./orderReportLines.ts";

const FINAL_BILLING = ["Paid", "Void", "Invitation"] as const;
type FinalBilling = (typeof FINAL_BILLING)[number];

type OrderChannel = "employee" | "delivery" | "selfOrdering";

export interface DailyReportBuildInput {
  businessId: Types.ObjectId;
  workDay?: string;
  dailyReferenceNumber?: number;
  session?: ClientSession | null;
}

export interface DailySalesReportProjection {
  employeesDailySalesReport: IBaseDailySalesReportEntry[];
  deliveryDailySalesReport: IBaseDailySalesReportEntry | undefined;
  selfOrderingSalesReport: ISelfOrderingDailySalesReport[] | undefined;
  businessPaymentMethods: IPaymentMethod[] | undefined;
  dailyTotalSalesBeforeAdjustments: number;
  dailyNetPaidAmount: number;
  dailyTipsReceived: number;
  dailyCostOfGoodsSold: number;
  dailyProfit: number;
  dailyCustomersServed: number;
  dailyAverageCustomerExpenditure: number;
  dailySoldGoods: IGoodsReduced[] | undefined;
  dailyVoidedGoods: IGoodsReduced[] | undefined;
  dailyInvitedGoods: IGoodsReduced[] | undefined;
  dailyTotalVoidValue: number;
  dailyTotalInvitedValue: number;
  dailyPosSystemCommission: number;
  dailyTaxAmount: number;
  dailyTipTaxAmount: number;
  dailyTaxByCategory: ITaxCategoryValue[] | undefined;
  dailyManualDiscountValue: number;
  dailyManualDiscountValueByReason: IReasonValue[] | undefined;
}

interface InstanceRow {
  _id: Types.ObjectId;
  salesPointId: Types.ObjectId;
  guests?: number;
  salesInstanceStatus?: string;
  openedByUserId?: Types.ObjectId;
  openedAsRole?: string;
  responsibleByUserId?: Types.ObjectId;
}

interface OrderRow {
  _id: Types.ObjectId;
  salesInstanceId: Types.ObjectId;
  billingStatus?: string;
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

const withSession = <T extends { session(session: ClientSession): T }>(
  query: T,
  session?: ClientSession | null,
): T => (session ? query.session(session) : query);

const resolveChannel = (
  instance: InstanceRow,
  salesPoint: SalesPointRow | undefined,
  orderCreatedAsRole?: string,
): OrderChannel => {
  if (salesPoint?.salesPointType === "delivery") return "delivery";
  if (
    instance.openedAsRole === "customer" ||
    (instance.openedAsRole !== "employee" && orderCreatedAsRole === "customer")
  ) {
    return "selfOrdering";
  }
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
    order,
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

async function loadSourceRows(
  input: DailyReportBuildInput,
  workDay: string | undefined,
  dailyReferenceNumber: number | undefined,
) {
  if (!workDay && dailyReferenceNumber === undefined) {
    return { instances: [], salesPoints: [], orders: [], payments: [] };
  }
  const session = input.session ?? undefined;
  const instanceFilter: Record<string, unknown> = {
    businessId: input.businessId,
  };
  if (workDay) {
    instanceFilter.$or = [
      { workDay },
      ...(dailyReferenceNumber !== undefined
        ? [{ workDay: { $exists: false }, dailyReferenceNumber }]
        : []),
    ];
  } else if (dailyReferenceNumber !== undefined) {
    instanceFilter.dailyReferenceNumber = dailyReferenceNumber;
  }

  const instances = await withSession(
    SalesInstance.find(withSoftDeleteFilter(instanceFilter))
      .select(
        "_id salesPointId guests salesInstanceStatus openedByUserId openedAsRole responsibleByUserId",
      )
      .lean<InstanceRow[]>(),
    session,
  );
  const instanceIds = instances.map((instance) => instance._id);

  const pointIds = [
    ...new Set(instances.map((instance) => String(instance.salesPointId))),
  ];
  const salesPoints =
    pointIds.length > 0
      ? await withSession(
          SalesPoint.find({
            _id: { $in: pointIds.map((id) => new Types.ObjectId(id)) },
          })
            .select("_id salesPointType selfOrdering")
            .lean<SalesPointRow[]>(),
          session,
        )
      : [];

  let orders: OrderRow[] = [];
  let payments: PaymentRow[] = [];
  if (instanceIds.length > 0) {
    orders = await withSession(
      Order.find(
        withSoftDeleteFilter({
          salesInstanceId: { $in: instanceIds },
          orderStatus: { $ne: "Draft" },
          billingStatus: { $in: [...FINAL_BILLING] },
        }),
      )
        .select(
          "_id salesInstanceId billingStatus orderGrossPrice orderNetPrice orderCostPrice orderTips paymentMethod businessGoodId addOns components createdByUserId createdAsRole discountPercentage orderTaxAmount orderTaxBreakdown orderTipTaxAmount +billingReasonCode",
        )
        .lean<OrderRow[]>(),
      session,
    );

    payments = await withSession(
      Payment.find(
        withSoftDeleteFilter({
          businessId: input.businessId,
          salesInstanceId: { $in: instanceIds },
        }),
      )
        .select(
          "_id salesInstanceId paymentMethodType methodBranch amount tipAmount tipTaxAmount takenByUserId",
        )
        .lean<PaymentRow[]>(),
      session,
    );
  }

  return { instances, salesPoints, orders, payments };
}

export async function buildDailySalesReport(
  input: DailyReportBuildInput,
): Promise<DailySalesReportProjection> {
  const session = input.session ?? null;
  const { instances, salesPoints, orders, payments } = await loadSourceRows(
    input,
    input.workDay,
    input.dailyReferenceNumber,
  );
  const instanceById = new Map(
    instances.map((instance) => [String(instance._id), instance]),
  );
  const salesPointById = new Map(
    salesPoints.map((point) => [String(point._id), point]),
  );

  const taxContext = await loadSettlementTaxContext(
    input.businessId,
    session,
  );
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
    session,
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
    const channel = resolveChannel(instance, salesPoint, order.createdAsRole);
    const userId = resolveActorForOrder(order, instance);
    if (!userId) continue;
    const bucket = getChannelBucket(channel, userId, instance.salesPointId);
    const billing = order.billingStatus as FinalBilling;
    const goodsLines = orderReportLines(order, true);

    if (billing === "Paid") {
      bucket.grossSales += toNumber(order.orderGrossPrice);
      bucket.cogs += toNumber(order.orderCostPrice);
      addGoods(bucket.soldGoods, goodsLines);

      const tax = taxBreakdownForOrder(order, goodCategoryById, taxContext);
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
      if (instancePayments.length === 0 || order.paymentMethod !== undefined) {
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

  // Process Payment-derived money. Payments count immediately even on open
  // bills, and stay recorded until a later refund path reverses them.
  for (const payment of payments) {
    const instance = instanceById.get(String(payment.salesInstanceId));
    if (!instance) continue;
    const salesPoint = salesPointById.get(String(instance.salesPointId));
    const channel = resolveChannel(instance, salesPoint);
    const bucket = getChannelBucket(
      channel,
      payment.takenByUserId,
      instance.salesPointId,
    );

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
    const channel = resolveChannel(instance, salesPoint);
    const instanceOrders = ordersByInstance.get(String(instance._id)) ?? [];
    const instancePayments = paymentsByInstance.get(String(instance._id)) ?? [];
    const responsible =
      channel === "employee"
        ? instance.responsibleByUserId ?? instance.openedByUserId
        : chooseFirstActor(instance, instanceOrders, instancePayments);
    if (!responsible) continue;
    const bucket = getChannelBucket(
      channel,
      responsible,
      instance.salesPointId,
    );
    bucket.covers += guests;
    if (instance.salesInstanceStatus !== "Closed") {
      bucket.hasOpenSalesInstances = true;
    }
  }

  const employeeRows = [...employees.values()]
    .filter(hasActivity)
    .map((bucket) => finalizeBucket(bucket, currency));
  const selfOrderingRows = [...selfOrdering.values()]
    .filter(hasActivity)
    .map(
      (bucket) =>
        finalizeBucket(bucket, currency) as ISelfOrderingDailySalesReport,
    );
  const deliveryRow =
    delivery && hasActivity(delivery)
      ? finalizeBucket(delivery, currency)
      : undefined;

  const allRows: Array<
    IBaseDailySalesReportEntry & { salesPointId?: Types.ObjectId }
  > = [...employeeRows, ...(deliveryRow ? [deliveryRow] : []), ...selfOrderingRows];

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
  const dailyPosSystemCommission = roundToMinorUnit(
    commissionableSales * commissionRate,
    currency,
  );
  const totalCovers = instances.reduce(
    (sum, instance) => sum + toNumber(instance.guests),
    0,
  );
  const netPaid = roundToMinorUnit(totalNet, currency);
  const cogs = roundToMinorUnit(totalCogs, currency);
  const taxes = taxRows(taxByCategory, currency);
  const manualDiscountRows = reasonRows(manualDiscountReasons, currency);
  const soldGoodsRows = goodsRows(soldGoods, currency);
  const voidedGoodsRows = goodsRows(voidedGoods, currency);
  const invitedGoodsRows = goodsRows(invitedGoods, currency);
  const paymentMethods =
    businessPaymentMethods.size > 0
      ? [...businessPaymentMethods.values()].map((method) => ({
          ...method,
          methodSalesTotal: roundToMinorUnit(
            method.methodSalesTotal,
            currency,
          ),
        }))
      : undefined;
  return {
    employeesDailySalesReport: employeeRows,
    deliveryDailySalesReport: deliveryRow,
    selfOrderingSalesReport:
      selfOrderingRows.length > 0 ? selfOrderingRows : undefined,
    businessPaymentMethods: paymentMethods,
    dailyTotalSalesBeforeAdjustments: roundToMinorUnit(totalGross, currency),
    dailyNetPaidAmount: netPaid,
    dailyTipsReceived: roundToMinorUnit(totalTips, currency),
    dailyCostOfGoodsSold: cogs,
    dailyProfit: roundToMinorUnit(netPaid - cogs, currency),
    dailyCustomersServed: totalCovers,
    dailyAverageCustomerExpenditure:
      totalCovers > 0 ? netPaid / totalCovers : 0,
    dailySoldGoods: soldGoodsRows,
    dailyVoidedGoods: voidedGoodsRows,
    dailyInvitedGoods: invitedGoodsRows,
    dailyTotalVoidValue: roundToMinorUnit(totalVoid, currency),
    dailyTotalInvitedValue: roundToMinorUnit(totalInvited, currency),
    dailyPosSystemCommission,
    dailyTaxAmount: roundToMinorUnit(totalTax, currency),
    dailyTipTaxAmount: roundToMinorUnit(totalTipTax, currency),
    dailyTaxByCategory: taxes,
    dailyManualDiscountValue: roundToMinorUnit(totalManualDiscount, currency),
    dailyManualDiscountValueByReason: manualDiscountRows,
  };
}

export default buildDailySalesReport;
