/**
 * Customer receipt builder.
 *
 * Projects the frozen post-settlement proof for one fully settled sales
 * instance: everything the bill carries at close plus each line's derived
 * allergens (with explicit none as []), every payment that closed the sitting
 * with its tender outcome, tax by category on amounts actually paid including
 * Tip-category tax, and the separate Review us QR block.
 */
import type { ClientSession, Types } from "mongoose";
import { allergensEnums } from "restaurant-pos-packages/enums";
import type {
  CustomerBillTaxRow,
  CustomerDocumentCopyKind,
} from "restaurant-pos-packages/interfaces/ICustomerBill";
import type {
  CustomerReceiptLine,
  CustomerReceiptPayment,
  CustomerReceiptReviewInvite,
  ICustomerReceipt,
} from "restaurant-pos-packages/interfaces/ICustomerReceipt";
import { roundToMinorUnit } from "../payments/billBalance.ts";
import { renderReviewQrDataUrl } from "./reviewQr.ts";
import type {
  OrderTaxBreakdown,
  SettlementTaxContext,
} from "../payments/settlementTax.ts";
import { resolveLocalDate } from "../utils/timezoneResolver.ts";
import {
  aggregateTaxBreakdown,
  documentIdentity,
  loadCustomerDocumentSources,
  orderTaxBreakdownsForDocument,
  toCustomerBillLines,
  type BillGoodSource,
  type BillOrderForContent,
  type BillPaymentSource,
} from "./buildCustomerBill.ts";

export interface CustomerReceiptSalesInstance {
  _id: Types.ObjectId;
  businessId: Types.ObjectId;
  salesPointId?: Types.ObjectId;
  billNumber?: number;
  receiptNumber: number;
}

export interface BuildCustomerReceiptParams {
  salesInstance: CustomerReceiptSalesInstance;
  issuedAt: Date;
  copyKind: CustomerDocumentCopyKind;
  reviewInvite: CustomerReceiptReviewInvite;
  session: ClientSession | null;
}

const ALLERGEN_ORDER = new Map(
  allergensEnums.map((allergen, index) => [allergen, index]),
);

/** Derived allergens from the main good and add-ons, in canonical order. */
function derivedAllergens(
  order: BillOrderForContent,
  goodById: ReadonlyMap<string, BillGoodSource>,
): string[] {
  const found = new Set<string>();
  const mainAllergens =
    goodById.get(String(order.businessGoodId))?.allergens ?? [];
  for (const allergen of mainAllergens) found.add(allergen);
  for (const addOnId of order.addOns ?? []) {
    for (const allergen of goodById.get(String(addOnId))?.allergens ?? []) {
      found.add(allergen);
    }
  }
  return [...found].sort(
    (a, b) =>
      (ALLERGEN_ORDER.get(a) ?? Number.MAX_SAFE_INTEGER) -
      (ALLERGEN_ORDER.get(b) ?? Number.MAX_SAFE_INTEGER),
  );
}

function toReceiptLines(
  orders: readonly BillOrderForContent[],
  goodById: ReadonlyMap<string, BillGoodSource>,
): CustomerReceiptLine[] {
  return toCustomerBillLines(orders, goodById).map((line, index) => ({
    ...line,
    allergens: derivedAllergens(orders[index], goodById),
  }));
}

function toReceiptPayments(
  payments: readonly BillPaymentSource[],
  currency: string,
): CustomerReceiptPayment[] {
  return payments.map((payment) => {
    const amount = payment.amount ?? 0;
    const tipAmount = payment.tipAmount ?? 0;
    return {
      paymentMethodType: payment.paymentMethodType,
      methodBranch: payment.methodBranch,
      amount,
      tipAmount,
      tenderedAmount:
        payment.tenderedAmount ?? roundToMinorUnit(amount + tipAmount, currency),
      changeAmount: payment.changeAmount ?? 0,
      keptAmount: payment.keptAmount ?? 0,
    };
  });
}

function buildReceiptTaxBreakdown(
  orderBreakdowns: ReadonlyMap<string, OrderTaxBreakdown>,
  payments: readonly CustomerReceiptPayment[],
  totalTipTax: number,
  taxContext: SettlementTaxContext,
): CustomerBillTaxRow[] {
  const breakdowns = new Map(orderBreakdowns);
  const totalTips = payments.reduce((sum, payment) => sum + payment.tipAmount, 0);
  if (totalTips > 0 || totalTipTax > 0) {
    breakdowns.set("__tip", {
      totalTax: totalTipTax,
      categories: [
        {
          category: "Tip",
          ratePercent: taxContext.taxConfig.Tip ?? 0,
          taxableAmount: totalTips,
          taxAmount: totalTipTax,
        },
      ],
    });
  }
  return aggregateTaxBreakdown(breakdowns, taxContext);
}

/** Build the immutable customer receipt body for a settled instance. */
export async function buildCustomerReceipt(
  params: BuildCustomerReceiptParams,
): Promise<ICustomerReceipt> {
  const { salesInstance, issuedAt, copyKind, reviewInvite, session } = params;
  const reviewQrDataUrl = await renderReviewQrDataUrl(reviewInvite.url);
  const sources = await loadCustomerDocumentSources({
    salesInstanceId: salesInstance._id,
    businessId: salesInstance.businessId,
    salesPointId: salesInstance.salesPointId,
    session,
  });
  const lines = toReceiptLines(sources.orders, sources.goodById);
  const payments = toReceiptPayments(
    sources.payments,
    sources.taxContext.currency,
  );
  const breakdowns = await orderTaxBreakdownsForDocument(
    sources.orders,
    sources.goodById,
    sources.taxContext,
    session,
  );
  const totalTipTax = sources.payments.reduce(
    (sum, payment) => sum + (payment.tipTaxAmount ?? 0),
    0,
  );

  return {
    copyKind,
    receiptNumber: salesInstance.receiptNumber,
    ...(salesInstance.billNumber != null
      ? { billNumber: salesInstance.billNumber }
      : {}),
    issuedAt: issuedAt.toISOString(),
    workDay: resolveLocalDate(issuedAt, sources.timezone),
    timezone: sources.timezone,
    ...documentIdentity(sources),
    lines,
    taxBreakdown: buildReceiptTaxBreakdown(
      breakdowns,
      payments,
      totalTipTax,
      sources.taxContext,
    ),
    reviewQr: {
      token: reviewInvite.token,
      url: reviewInvite.url,
      qrDataUrl: reviewQrDataUrl,
    },
    totalOwed: sources.balance.totalNetOwed,
    totalSettled: sources.balance.totalSettled,
    outstandingBalance: sources.balance.outstandingBalance,
    payments,
  };
}
