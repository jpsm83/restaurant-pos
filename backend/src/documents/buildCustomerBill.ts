/**
 * Customer bill content builder and shared document source loader.
 *
 * Single required-content projection for the pre-settlement check: venue and
 * Company identity, issue datetime/work day in the business timezone,
 * sales-point context, committed main goods and add-ons (Void/Invitation kept
 * and flagged uncharged), discounts/promotions, tax breakdown by category on
 * amounts still chargeable, batch identification codes, totals, and recorded
 * payments. Content derives live from the current committed orders, batches,
 * payments, Company/Business identity, and current tax rates while the tab is
 * open; settled lines use their stamped tax breakdown. A bill never carries a
 * review QR or handover pass.
 */
import { Types, type ClientSession } from "mongoose";
import {
  isUnchargedBillingStatus,
  taxCategoriesEnums,
  type BillingStatus,
  type GoodsTaxCategory,
  type TaxCategory,
} from "restaurant-pos-packages/enums";
import type {
  CustomerBillAddress,
  CustomerBillLine,
  CustomerBillPayment,
  CustomerBillTaxRow,
  ICustomerBill,
  CustomerDocumentCopyKind,
} from "restaurant-pos-packages/interfaces/ICustomerBill";

import { loadBusinessGoodsByIds } from "../businessGoods/loadBusinessGoodsByIds.ts";
import Batch from "../models/batch.ts";
import Business from "../models/business.ts";
import Company from "../models/company.ts";
import Order from "../models/order.ts";
import Payment from "../models/payment.ts";
import SalesPoint from "../models/salesPoint.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { readBillBalance, roundToMinorUnit } from "../payments/billBalance.ts";
import {
  loadSettlementTaxContext,
  orderTaxBreakdownsForSettlement,
  stampedOrderTaxBreakdown,
  type OrderLineForTax,
  type OrderTaxBreakdown,
  type SettlementTaxContext,
  type StampedOrderForTax,
} from "../payments/settlementTax.ts";
import {
  resolveLocalDate,
  resolveVenueTimezone,
} from "../utils/timezoneResolver.ts";

export interface BillOrderForContent extends StampedOrderForTax {
  orderGrossPrice?: number;
  orderNetPrice?: number;
  promotionApplyed?: string;
  discountPercentage?: number;
  addOns?: Types.ObjectId[];
}

export interface BillGoodSource {
  name?: string;
  allergens?: string[];
  taxCategory?: GoodsTaxCategory;
}

interface BillBusinessSource {
  tradeName?: string;
  address?: CustomerBillAddress;
  currencyTrade?: string;
  timezone?: unknown;
  companyId?: Types.ObjectId;
}

interface BillBatchSource {
  _id: Types.ObjectId;
  identificationCode: string;
}

interface BillSalesPointSource {
  salesPointName?: string;
  salesPointType?: string;
}

export interface BillPaymentSource {
  paymentMethodType: CustomerBillPayment["paymentMethodType"];
  methodBranch: string;
  amount?: number;
  tipAmount?: number;
  tipTaxAmount?: number;
  tenderedAmount?: number;
  changeAmount?: number;
  keptAmount?: number;
}

export interface CustomerBillSalesInstance {
  _id: Types.ObjectId;
  businessId: Types.ObjectId;
  salesPointId?: Types.ObjectId;
  billNumber: number;
  billRequestedAt?: Date;
}

export interface BillDocumentSources {
  business: BillBusinessSource | null;
  company: { legalName?: string; taxNumber?: string } | null;
  salesPoint: BillSalesPointSource | null;
  batches: BillBatchSource[];
  orders: BillOrderForContent[];
  goodById: Map<string, BillGoodSource>;
  payments: BillPaymentSource[];
  balance: Awaited<ReturnType<typeof readBillBalance>>;
  taxContext: SettlementTaxContext;
  timezone: string;
}

export interface BuildCustomerBillParams {
  salesInstance: CustomerBillSalesInstance;
  copyKind: CustomerDocumentCopyKind;
  session: ClientSession | null;
}

/** Load the batches and committed orders that make up the bill. */
async function loadBillBatchesAndOrders(
  salesInstanceId: Types.ObjectId,
  session: ClientSession | null,
): Promise<{ batches: BillBatchSource[]; orders: BillOrderForContent[] }> {
  const batches = await Batch.find(withSoftDeleteFilter({ salesInstanceId }))
    .select("identificationCode sentAt")
    .sort({ sentAt: 1, _id: 1 })
    .session(session)
    .lean<BillBatchSource[]>();

  const batchIds = batches.map((batch) => batch._id);
  const orders = batchIds.length
    ? await Order.find(withSoftDeleteFilter({ batchId: { $in: batchIds } }))
        .select(
          "billingStatus orderGrossPrice orderNetPrice promotionApplyed discountPercentage components businessGoodId addOns orderTaxAmount orderTaxBreakdown",
        )
        .sort({ createdAt: 1, _id: 1 })
        .session(session)
        .lean<BillOrderForContent[]>()
    : [];

  return { batches, orders };
}

/** Resolve order good names, allergens, and categories, including soft-deleted goods. */
async function loadBillGoodById(
  orders: readonly BillOrderForContent[],
  session: ClientSession | null,
): Promise<Map<string, BillGoodSource>> {
  const goodIds = new Set<string>();
  for (const order of orders) {
    goodIds.add(String(order.businessGoodId));
    for (const addOnId of order.addOns ?? []) goodIds.add(String(addOnId));
  }
  const goods = await loadBusinessGoodsByIds<BillGoodSource>(
    goodIds,
    "name allergens taxCategory",
    session,
  );
  return new Map(goods.map((good) => [String(good._id), good]));
}

/**
 * Load every source a customer document projection needs for one sales
 * instance: identity, lines, goods, payments, balance, and tax context.
 */
export async function loadCustomerDocumentSources(params: {
  salesInstanceId: Types.ObjectId;
  businessId: Types.ObjectId;
  salesPointId?: Types.ObjectId;
  session: ClientSession | null;
}): Promise<BillDocumentSources> {
  const { salesInstanceId, businessId, salesPointId, session } = params;

  const business = await Business.findById(businessId)
    .select("tradeName address currencyTrade timezone companyId")
    .session(session)
    .lean<BillBusinessSource | null>();

  const company = business?.companyId
    ? await Company.findById(business.companyId)
        .select("legalName taxNumber")
        .session(session)
        .lean<{ legalName?: string; taxNumber?: string }>()
    : null;

  const salesPoint = salesPointId
    ? await SalesPoint.findById(salesPointId)
        .select("salesPointName salesPointType")
        .session(session)
        .lean<BillSalesPointSource>()
    : null;

  const { batches, orders } = await loadBillBatchesAndOrders(
    salesInstanceId,
    session,
  );
  const goodById = await loadBillGoodById(orders, session);

  const payments = await Payment.find(
    withSoftDeleteFilter({ salesInstanceId }),
  )
    .select(
      "paymentMethodType methodBranch amount tipAmount tipTaxAmount tenderedAmount changeAmount keptAmount takenAt",
    )
    .sort({ takenAt: 1, _id: 1 })
    .session(session)
    .lean<BillPaymentSource[]>();

  const balance = await readBillBalance(salesInstanceId, session ?? undefined);
  const taxContext = await loadSettlementTaxContext(businessId, session);
  const timezone = resolveVenueTimezone(business?.timezone);

  return {
    business,
    company,
    salesPoint,
    batches,
    orders,
    goodById,
    payments,
    balance,
    taxContext,
    timezone,
  };
}

/** Project committed orders into customer bill lines. */
export function toCustomerBillLines(
  orders: readonly BillOrderForContent[],
  goodById: ReadonlyMap<string, BillGoodSource>,
): CustomerBillLine[] {
  return orders.map((order) => {
    const status = (order.billingStatus ?? "Open") as BillingStatus;
    const line: CustomerBillLine = {
      orderId: String(order._id),
      mainGoodName: goodById.get(String(order.businessGoodId))?.name ?? "",
      addOnNames: (order.addOns ?? [])
        .map((addOnId) => goodById.get(String(addOnId))?.name)
        .filter((name): name is string => Boolean(name)),
      grossAmount: order.orderGrossPrice ?? order.orderNetPrice ?? 0,
      netAmount: order.orderNetPrice ?? 0,
      billingStatus: status,
      uncharged: isUnchargedBillingStatus(status),
    };
    if (order.promotionApplyed) line.promotionName = order.promotionApplyed;
    if (order.discountPercentage !== undefined) {
      line.manualDiscountPercentage = order.discountPercentage;
    }
    return line;
  });
}

/**
 * Resolve each chargeable line's tax breakdown: settled Paid lines use their
 * stamped snapshot (with the legacy category fallback); other lines derive
 * live from the current tax configuration.
 */
export async function orderTaxBreakdownsForDocument(
  orders: readonly BillOrderForContent[],
  goodById: ReadonlyMap<string, BillGoodSource>,
  taxContext: SettlementTaxContext,
  session: ClientSession | null,
): Promise<Map<string, OrderTaxBreakdown>> {
  const chargeable = orders.filter(
    (order) => !isUnchargedBillingStatus(order.billingStatus),
  );
  const needsLive = chargeable.filter(
    (order) =>
      order.billingStatus !== "Paid" || order.orderTaxAmount === undefined,
  );
  const live = needsLive.length
    ? await orderTaxBreakdownsForSettlement(needsLive, taxContext, session)
    : new Map<string, OrderTaxBreakdown>();
  const categoryByGoodId = new Map(
    [...goodById.entries()].map(([id, good]) => [id, good.taxCategory]),
  );

  const resolved = new Map<string, OrderTaxBreakdown>();
  for (const order of chargeable) {
    const stamped =
      order.billingStatus === "Paid"
        ? stampedOrderTaxBreakdown(order, categoryByGoodId, taxContext)
        : undefined;
    const breakdown = stamped ?? live.get(String(order._id));
    if (breakdown) resolved.set(String(order._id), breakdown);
  }
  return resolved;
}

/** Roll per-line category tax up into document tax breakdown rows. */
export function aggregateTaxBreakdown(
  breakdowns: ReadonlyMap<string, OrderTaxBreakdown>,
  taxContext: SettlementTaxContext,
): CustomerBillTaxRow[] {
  const totalsByCategory = new Map<
    TaxCategory,
    { taxableAmount: number; taxAmount: number; ratePercent: number }
  >();
  for (const breakdown of breakdowns.values()) {
    for (const share of breakdown.categories) {
      const totals = totalsByCategory.get(share.category) ?? {
        taxableAmount: 0,
        taxAmount: 0,
        ratePercent: share.ratePercent,
      };
      totals.taxableAmount += share.taxableAmount;
      totals.taxAmount += share.taxAmount;
      totalsByCategory.set(share.category, totals);
    }
  }

  const rows: CustomerBillTaxRow[] = [];
  for (const category of taxCategoriesEnums) {
    const totals = totalsByCategory.get(category);
    if (!totals || (totals.taxableAmount <= 0 && totals.taxAmount <= 0)) {
      continue;
    }
    rows.push({
      category,
      ratePercent: totals.ratePercent ?? taxContext.taxConfig[category] ?? 0,
      taxableAmount: roundToMinorUnit(totals.taxableAmount, taxContext.currency),
      taxAmount: roundToMinorUnit(totals.taxAmount, taxContext.currency),
    });
  }
  return rows;
}

/** Project recorded payments into the bill's payment list. */
export function toBillPayments(
  payments: readonly BillPaymentSource[],
): CustomerBillPayment[] {
  return payments.map((payment) => ({
    paymentMethodType: payment.paymentMethodType,
    methodBranch: payment.methodBranch,
    amount: payment.amount ?? 0,
    tipAmount: payment.tipAmount ?? 0,
  }));
}

/** Shared venue/company/sales-point/batch projections for bill and receipt. */
export function documentIdentity(
  sources: Pick<
    BillDocumentSources,
    "business" | "company" | "salesPoint" | "batches" | "taxContext"
  >,
) {
  return {
    currency: sources.business?.currencyTrade ?? sources.taxContext.currency,
    venue: {
      tradeName: sources.business?.tradeName ?? "",
      address: sources.business?.address,
    },
    company: {
      legalName: sources.company?.legalName,
      taxNumber: sources.company?.taxNumber,
    },
    salesPoint: {
      name: sources.salesPoint?.salesPointName,
      type: sources.salesPoint?.salesPointType,
    },
    batches: sources.batches.map((batch) => ({
      identificationCode: batch.identificationCode,
    })),
  };
}

/**
 * Build the live customer bill for a sales instance that already has a bill
 * number. `copyKind` is the presentation mark of this response.
 */
export async function buildCustomerBill(
  params: BuildCustomerBillParams,
): Promise<ICustomerBill> {
  const { salesInstance, copyKind, session } = params;
  const sources = await loadCustomerDocumentSources({
    salesInstanceId: salesInstance._id,
    businessId: salesInstance.businessId,
    salesPointId: salesInstance.salesPointId,
    session,
  });
  const lineItems = toCustomerBillLines(sources.orders, sources.goodById);
  const taxBreakdowns = await orderTaxBreakdownsForDocument(
    sources.orders,
    sources.goodById,
    sources.taxContext,
    session,
  );
  const issuedAt = salesInstance.billRequestedAt ?? new Date();

  return {
    copyKind,
    billNumber: salesInstance.billNumber,
    issuedAt: issuedAt.toISOString(),
    workDay: resolveLocalDate(issuedAt, sources.timezone),
    timezone: sources.timezone,
    ...documentIdentity(sources),
    lines: lineItems,
    taxBreakdown: aggregateTaxBreakdown(taxBreakdowns, sources.taxContext),
    totalOwed: sources.balance.totalNetOwed,
    totalSettled: sources.balance.totalSettled,
    outstandingBalance: sources.balance.outstandingBalance,
    payments: toBillPayments(sources.payments),
  };
}
