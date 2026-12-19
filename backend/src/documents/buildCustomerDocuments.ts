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
  taxCategoriesEnums,
  unchargedBillingStatusEnums,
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

import Batch from "../models/batch.ts";
import Business from "../models/business.ts";
import BusinessGood from "../models/businessGood.ts";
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
} from "../payments/settlementTax.ts";
import { resolveLocalDate } from "../utils/timezoneResolver.ts";
import { resolveVenueTimezone } from "../businessGoods/manualUnavailability.ts";

const UNCHARGED = new Set<string>(unchargedBillingStatusEnums);

interface BillOrderForContent extends OrderLineForTax {
  billingStatus?: BillingStatus;
  orderGrossPrice?: number;
  orderNetPrice?: number;
  promotionApplyed?: string;
  discountPercentage?: number;
  addOns?: Types.ObjectId[];
}

export interface CustomerBillSalesInstance {
  _id: Types.ObjectId;
  businessId: Types.ObjectId;
  salesPointId?: Types.ObjectId;
  dailyReferenceNumber?: number;
  billNumber: number;
  billRequestedAt?: Date;
}

export interface BuildCustomerBillParams {
  salesInstance: CustomerBillSalesInstance;
  copyKind: CustomerDocumentCopyKind;
  session?: ClientSession;
}

function billingStatusOf(order: BillOrderForContent): BillingStatus {
  return (order.billingStatus ?? "Open") as BillingStatus;
}

/**
 * Build the live customer bill for a sales instance that already has a bill
 * number. `copyKind` is the presentation mark of this response.
 */
export async function buildCustomerBill(
  params: BuildCustomerBillParams,
): Promise<ICustomerBill> {
  const { salesInstance, copyKind, session } = params;
  const querySession = session ?? null;

  const business = await Business.findById(salesInstance.businessId)
    .select("tradeName address currencyTrade timezone companyId")
    .session(querySession)
    .lean<{
      tradeName?: string;
      address?: CustomerBillAddress;
      currencyTrade?: string;
      timezone?: unknown;
      companyId?: Types.ObjectId;
    }>();

  const company = business?.companyId
    ? await Company.findById(business.companyId)
        .select("legalName taxNumber")
        .session(querySession)
        .lean<{ legalName?: string; taxNumber?: string }>()
    : null;

  const salesPoint = salesInstance.salesPointId
    ? await SalesPoint.findById(salesInstance.salesPointId)
        .select("salesPointName salesPointType")
        .session(querySession)
        .lean<{ salesPointName?: string; salesPointType?: string }>()
    : null;

  const batches = await Batch.find(
    withSoftDeleteFilter({ salesInstanceId: salesInstance._id }),
  )
    .select("identificationCode sentAt")
    .sort({ sentAt: 1, _id: 1 })
    .session(querySession)
    .lean<Array<{ _id: Types.ObjectId; identificationCode: string }>>();

  const batchIds = batches.map((batch) => batch._id);
  const orders = batchIds.length
    ? await Order.find(
        withSoftDeleteFilter({ batchId: { $in: batchIds } }),
      )
        .select(
          "billingStatus orderGrossPrice orderNetPrice promotionApplyed discountPercentage components businessGoodId addOns",
        )
        .sort({ createdAt: 1, _id: 1 })
        .session(querySession)
        .lean<BillOrderForContent[]>()
    : [];

  // Goods may be soft-deleted; their sent lines still show the name the
  // guest ordered.
  const goodIds = new Set<string>();
  for (const order of orders) {
    goodIds.add(String(order.businessGoodId));
    for (const addOnId of order.addOns ?? []) goodIds.add(String(addOnId));
  }
  const goods = goodIds.size
    ? await BusinessGood.find(
        withSoftDeleteFilter(
          { _id: { $in: [...goodIds].map((id) => new Types.ObjectId(id)) } },
          true,
        ),
      )
        .select("name")
        .session(querySession)
        .lean<Array<{ _id: Types.ObjectId; name?: string }>>()
    : [];
  const goodNameById = new Map(
    goods.map((good) => [String(good._id), good.name ?? ""]),
  );

  const payments = await Payment.find(
    withSoftDeleteFilter({ salesInstanceId: salesInstance._id }),
  )
    .select("paymentMethodType methodBranch amount tipAmount takenAt")
    .sort({ takenAt: 1, _id: 1 })
    .session(querySession)
    .lean<
      Array<{
        paymentMethodType: CustomerBillPayment["paymentMethodType"];
        methodBranch: string;
        amount?: number;
        tipAmount?: number;
      }>
    >();

  const balance = await readBillBalance(salesInstance._id, session);

  const taxContext = await loadSettlementTaxContext(
    salesInstance.businessId,
    session,
  );
  const taxBreakdowns = await orderTaxBreakdownsForSettlement(
    orders,
    taxContext,
    session,
  );

  const lines: CustomerBillLine[] = orders.map((order) => {
    const status = billingStatusOf(order);
    const line: CustomerBillLine = {
      orderId: String(order._id),
      mainGoodName: goodNameById.get(String(order.businessGoodId)) ?? "",
      addOnNames: (order.addOns ?? [])
        .map((addOnId) => goodNameById.get(String(addOnId)))
        .filter((name): name is string => Boolean(name)),
      grossAmount: order.orderGrossPrice ?? order.orderNetPrice ?? 0,
      netAmount: order.orderNetPrice ?? 0,
      billingStatus: status,
      uncharged: UNCHARGED.has(status),
    };
    if (order.promotionApplyed) line.promotionName = order.promotionApplyed;
    if (order.discountPercentage !== undefined) {
      line.manualDiscountPercentage = order.discountPercentage;
    }
    return line;
  });

  const taxableByCategory = new Map<
    TaxCategory,
    { taxableAmount: number; taxAmount: number }
  >();
  for (const breakdown of taxBreakdowns.values()) {
    for (const share of breakdown.categories) {
      const current = taxableByCategory.get(share.category) ?? {
        taxableAmount: 0,
        taxAmount: 0,
      };
      current.taxableAmount += share.taxableAmount;
      current.taxAmount += share.taxAmount;
      taxableByCategory.set(share.category, current);
    }
  }
  const taxBreakdown: CustomerBillTaxRow[] = taxCategoriesEnums
    .filter((category) => {
      const totals = taxableByCategory.get(category);
      return (
        totals !== undefined &&
        (totals.taxableAmount > 0 || totals.taxAmount > 0)
      );
    })
    .map((category) => {
      const totals = taxableByCategory.get(category)!;
      return {
        category,
        ratePercent: taxContext.taxConfig[category] ?? 0,
        taxableAmount: roundToMinorUnit(
          totals.taxableAmount,
          taxContext.currency,
        ),
        taxAmount: roundToMinorUnit(totals.taxAmount, taxContext.currency),
      };
    });

  const timezone = resolveVenueTimezone(business?.timezone);
  const issuedAt = salesInstance.billRequestedAt ?? new Date();

  return {
    kind: "bill",
    copyKind,
    billNumber: salesInstance.billNumber,
    issuedAt: issuedAt.toISOString(),
    workDay: resolveLocalDate(issuedAt, timezone),
    dailyReferenceNumber: salesInstance.dailyReferenceNumber ?? 0,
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
    lines,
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
