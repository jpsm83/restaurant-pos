/**
 * Customer bill content builder.
 *
 * Single required-content projection for the pre-settlement check: venue and
 * Company identity, issue datetime/work day in the business timezone,
 * sales-point context, committed main goods and add-ons (Void/Invitation kept
 * and flagged uncharged), discounts/promotions, tax breakdown by category on
 * amounts still chargeable, batch identification codes, totals, and recorded
 * payments. Content derives live from the current committed orders, batches,
 * payments, Company/Business identity, and current tax rates while the tab is
 * open. A bill never carries a review QR or handover pass.
 */
import { Types, type ClientSession } from "mongoose";
import {
  isUnchargedBillingStatus,
  taxCategoriesEnums,
  type BillingStatus,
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
  type OrderLineForTax,
  type OrderTaxBreakdown,
  type SettlementTaxContext,
} from "../payments/settlementTax.ts";
import {
  resolveLocalDate,
  resolveVenueTimezone,
} from "../utils/timezoneResolver.ts";

interface BillOrderForContent extends OrderLineForTax {
  orderGrossPrice?: number;
  orderNetPrice?: number;
  promotionApplyed?: string;
  discountPercentage?: number;
  addOns?: Types.ObjectId[];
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

interface BillPaymentSource {
  paymentMethodType: CustomerBillPayment["paymentMethodType"];
  methodBranch: string;
  amount?: number;
  tipAmount?: number;
}

export interface CustomerBillSalesInstance {
  _id: Types.ObjectId;
  businessId: Types.ObjectId;
  salesPointId?: Types.ObjectId;
  billNumber: number;
  billRequestedAt?: Date;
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
          "billingStatus orderGrossPrice orderNetPrice promotionApplyed discountPercentage components businessGoodId addOns",
        )
        .sort({ createdAt: 1, _id: 1 })
        .session(session)
        .lean<BillOrderForContent[]>()
    : [];

  return { batches, orders };
}

/** Resolve order good names, including soft-deleted goods. */
async function loadGoodNameById(
  orders: readonly BillOrderForContent[],
  session: ClientSession | null,
): Promise<Map<string, string>> {
  const goodIds = new Set<string>();
  for (const order of orders) {
    goodIds.add(String(order.businessGoodId));
    for (const addOnId of order.addOns ?? []) goodIds.add(String(addOnId));
  }
  const goods = await loadBusinessGoodsByIds<{ name?: string }>(
    goodIds,
    "name",
    session,
  );
  return new Map(goods.map((good) => [String(good._id), good.name ?? ""]));
}

/** Project committed orders into customer bill lines. */
function toCustomerBillLines(
  orders: readonly BillOrderForContent[],
  goodNameById: ReadonlyMap<string, string>,
): CustomerBillLine[] {
  return orders.map((order) => {
    const status = (order.billingStatus ?? "Open") as BillingStatus;
    const line: CustomerBillLine = {
      orderId: String(order._id),
      mainGoodName: goodNameById.get(String(order.businessGoodId)) ?? "",
      addOnNames: (order.addOns ?? [])
        .map((addOnId) => goodNameById.get(String(addOnId)))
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

/** Roll per-line category tax up into the bill's tax breakdown rows. */
function buildTaxBreakdown(
  taxBreakdowns: ReadonlyMap<string, OrderTaxBreakdown>,
  taxContext: SettlementTaxContext,
): CustomerBillTaxRow[] {
  const totalsByCategory = new Map<
    TaxCategory,
    { taxableAmount: number; taxAmount: number }
  >();
  for (const breakdown of taxBreakdowns.values()) {
    for (const share of breakdown.categories) {
      const totals = totalsByCategory.get(share.category) ?? {
        taxableAmount: 0,
        taxAmount: 0,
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
      ratePercent: taxContext.taxConfig[category] ?? 0,
      taxableAmount: roundToMinorUnit(totals.taxableAmount, taxContext.currency),
      taxAmount: roundToMinorUnit(totals.taxAmount, taxContext.currency),
    });
  }
  return rows;
}

/**
 * Build the live customer bill for a sales instance that already has a bill
 * number. `copyKind` is the presentation mark of this response.
 */
export async function buildCustomerBill(
  params: BuildCustomerBillParams,
): Promise<ICustomerBill> {
  const { salesInstance, copyKind, session } = params;

  const business = await Business.findById(salesInstance.businessId)
    .select("tradeName address currencyTrade timezone companyId")
    .session(session)
    .lean<BillBusinessSource | null>();

  const company = business?.companyId
    ? await Company.findById(business.companyId)
        .select("legalName taxNumber")
        .session(session)
        .lean<{ legalName?: string; taxNumber?: string }>()
    : null;

  const salesPoint = salesInstance.salesPointId
    ? await SalesPoint.findById(salesInstance.salesPointId)
        .select("salesPointName salesPointType")
        .session(session)
        .lean<BillSalesPointSource>()
    : null;

  const { batches, orders } = await loadBillBatchesAndOrders(
    salesInstance._id,
    session,
  );
  const goodNameById = await loadGoodNameById(orders, session);
  const lineItems = toCustomerBillLines(orders, goodNameById);

  const payments = await Payment.find(
    withSoftDeleteFilter({ salesInstanceId: salesInstance._id }),
  )
    .select("paymentMethodType methodBranch amount tipAmount takenAt")
    .sort({ takenAt: 1, _id: 1 })
    .session(session)
    .lean<BillPaymentSource[]>();

  const balance = await readBillBalance(salesInstance._id, session ?? undefined);
  const taxContext = await loadSettlementTaxContext(
    salesInstance.businessId,
    session,
  );
  const taxBreakdowns = await orderTaxBreakdownsForSettlement(
    orders,
    taxContext,
    session,
  );
  const taxBreakdown = buildTaxBreakdown(taxBreakdowns, taxContext);

  const timezone = resolveVenueTimezone(business?.timezone);
  const issuedAt = salesInstance.billRequestedAt ?? new Date();

  return {
    copyKind,
    billNumber: salesInstance.billNumber,
    issuedAt: issuedAt.toISOString(),
    workDay: resolveLocalDate(issuedAt, timezone),
    timezone,
    currency: business?.currencyTrade ?? taxContext.currency,
    venue: {
      tradeName: business?.tradeName ?? "",
      address: business?.address,
    },
    company: {
      legalName: company?.legalName,
      taxNumber: company?.taxNumber,
    },
    salesPoint: {
      name: salesPoint?.salesPointName,
      type: salesPoint?.salesPointType,
    },
    batches: batches.map((batch) => ({
      identificationCode: batch.identificationCode,
    })),
    lines: lineItems,
    taxBreakdown,
    totalOwed: balance.totalNetOwed,
    totalSettled: balance.totalSettled,
    outstandingBalance: balance.outstandingBalance,
    payments: payments.map((payment) => ({
      paymentMethodType: payment.paymentMethodType,
      methodBranch: payment.methodBranch,
      amount: payment.amount ?? 0,
      tipAmount: payment.tipAmount ?? 0,
    })),
  };
}
