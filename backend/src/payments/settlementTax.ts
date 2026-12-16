/**
 * Tax recorded at settlement. Prices are tax-inclusive, so a line's tax is
 * drawn out of its final (net) price at its category rate: amount × r/(1+r)
 * with r the rate as a fraction, rounded to the currency minor unit. The
 * customer's final price never changes. Void and invitation lines are
 * untaxed. Add-ons fold into orderNetPrice with no per-add-on amounts
 * stored, so a line taxes at its main good's rate. Rates come from the
 * business tax configuration as it reads at
 * settlement; the recorded amount is a snapshot later edits never recompute.
 */
import { Types, type ClientSession } from "mongoose";
import {
  currencyMinorUnitDigits,
  taxCategoriesEnums,
  unchargedBillingStatusEnums,
  type GoodsTaxCategory,
  type TaxCategory,
} from "restaurant-pos-packages/enums";
import type { ITaxConfiguration } from "restaurant-pos-packages/interfaces/IBusiness";
import Business from "../models/business.ts";
import BusinessGood from "../models/businessGood.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";

/** Round a money amount to the currency's minor unit (0 digits for JPY). */
function roundToMinorUnit(value: number, currency: string): number {
  const factor = 10 ** currencyMinorUnitDigits(currency);
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/**
 * The tax drawn out of a tax-inclusive amount at a percent rate
 * (10 = 10%): amount × r/(1+r), rounded to the currency minor unit.
 */
export function extractedTax(
  amount: number,
  ratePercent: number,
  currency: string,
): number {
  if (amount <= 0 || ratePercent <= 0) return 0;
  const r = ratePercent / 100;
  return roundToMinorUnit((amount * r) / (1 + r), currency);
}

export interface SettlementTaxContext {
  taxConfig: ITaxConfiguration;
  currency: string;
}

interface BusinessTaxSource {
  currencyTrade?: string;
  taxConfig?: Partial<Record<TaxCategory, number>>;
}

/** The business's current rates and currency, for stamping at settlement. */
export async function loadSettlementTaxContext(
  businessId: Types.ObjectId,
  session: ClientSession,
): Promise<SettlementTaxContext> {
  const business = await Business.findById(businessId)
    .select("currencyTrade taxConfig")
    .session(session)
    .lean<BusinessTaxSource | null>();

  const taxConfig = Object.fromEntries(
    taxCategoriesEnums.map((category) => [
      category,
      Number(business?.taxConfig?.[category] ?? 0),
    ]),
  ) as ITaxConfiguration;

  return {
    taxConfig,
    // currencyTrade is required on Business; a missing business reads as a
    // two-decimal currency rather than failing settlement.
    currency: business?.currencyTrade ?? "",
  };
}

export interface OrderLineForTax {
  _id: Types.ObjectId;
  businessGoodId: Types.ObjectId;
  orderNetPrice?: number;
  billingStatus?: string;
}

/**
 * The tax each order line records at settlement, keyed by order id. A line's
 * rate is its good's tax category rate applied to its final net price; a
 * good with no category (or a missing rate) records 0, and void/invitation
 * lines are untaxed.
 */
export async function orderTaxesForSettlement(
  orders: readonly OrderLineForTax[],
  context: SettlementTaxContext,
  session: ClientSession,
): Promise<Map<string, number>> {
  const taxes = new Map<string, number>();
  const goodIds = [
    ...new Set(orders.map((order) => String(order.businessGoodId))),
  ].map((id) => new Types.ObjectId(id));

  // Include soft-deleted goods: a deleted good still carries the category
  // its already-sent lines tax at.
  const goods = goodIds.length
    ? await BusinessGood.find(
        withSoftDeleteFilter({ _id: { $in: goodIds } }, true),
      )
        .select("taxCategory")
        .session(session)
        .lean<{ _id: Types.ObjectId; taxCategory?: GoodsTaxCategory }[]>()
    : [];
  const categoryByGoodId = new Map(
    goods.map((good) => [String(good._id), good.taxCategory]),
  );

  for (const order of orders) {
    if (
      order.billingStatus &&
      (unchargedBillingStatusEnums as readonly string[]).includes(
        order.billingStatus,
      )
    ) {
      taxes.set(String(order._id), 0);
      continue;
    }
    const category = categoryByGoodId.get(String(order.businessGoodId));
    const rate = category ? context.taxConfig[category] : 0;
    taxes.set(
      String(order._id),
      extractedTax(order.orderNetPrice ?? 0, rate ?? 0, context.currency),
    );
  }

  return taxes;
}
