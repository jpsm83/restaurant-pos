/**
 * Tax recorded at settlement. Prices are tax-inclusive, so a line's tax is
 * drawn out of its final (net) price at its category rate: amount × r/(1+r)
 * with r the rate as a fraction, rounded to the currency minor unit. The
 * customer's final price never changes. Void and invitation lines are
 * untaxed. A line sent with price components taxes each component at its
 * own frozen category's rate: discounts allocate proportionally across
 * components (residual minor units adjust the largest component, the main
 * good winning ties, so the components sum exactly to the line net) and the
 * recorded tax sums the per-component extracted tax. A line with no
 * components keeps the previous behaviour — the whole net taxed at its main
 * good's current category rate. Rates come from the business tax
 * configuration as it reads at settlement (categories stay frozen on the
 * components); the recorded amount is a snapshot later edits never recompute.
 */
import { Types, type ClientSession } from "mongoose";
import {
  currencyMinorUnitDigits,
  taxCategoriesEnums,
  unchargedBillingStatusEnums,
  type GoodsTaxCategory,
  type TaxCategory,
} from "restaurant-pos-packages/enums";
import { roundToMinorUnit } from "./billBalance.ts";
import type { ITaxConfiguration } from "restaurant-pos-packages/interfaces/IBusiness";
import type { IOrderComponent } from "restaurant-pos-packages/interfaces/IOrder";
import Business from "../models/business.ts";
import BusinessGood from "../models/businessGood.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";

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
  session?: ClientSession,
): Promise<SettlementTaxContext> {
  const business = await Business.findById(businessId)
    .select("currencyTrade taxConfig")
    .session(session ?? null)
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

/** The frozen component fields settlement tax reads. */
export type OrderComponentForTax = Pick<
  IOrderComponent,
  "sellingPrice" | "taxCategory"
> & { businessGoodId?: Types.ObjectId };

export interface OrderLineForTax {
  _id: Types.ObjectId;
  businessGoodId: Types.ObjectId;
  orderNetPrice?: number;
  billingStatus?: string;
  components?: OrderComponentForTax[];
}

/**
 * The line net allocated across its frozen components, in whole currency
 * amounts. Each component's proportional share is rounded to the minor
 * unit; the residual minor units adjust the largest component (the main
 * good, first, wins ties) so the shares sum exactly to the line net. A
 * zero-priced component set allocates the whole net to the main good.
 */
function componentAmounts(
  components: readonly OrderComponentForTax[],
  netPrice: number,
  currency: string,
): number[] {
  const factor = 10 ** currencyMinorUnitDigits(currency);
  const netMinor = Math.round(netPrice * factor);
  if (netMinor <= 0) return components.map(() => 0);

  // A missing or non-finite frozen price (corrupt catalogue data written
  // around the model validators) allocates zero rather than poisoning
  // the whole line's tax with NaN.
  const prices = components.map((component) =>
    Number.isFinite(component.sellingPrice)
      ? Math.max(0, component.sellingPrice)
      : 0,
  );
  const totalPrice = prices.reduce((sum, price) => sum + price, 0);

  const allocatedMinor =
    totalPrice <= 0
      ? prices.map((_, index) => (index === 0 ? netMinor : 0))
      : prices.map((price) => Math.round((netMinor * price) / totalPrice));

  // Largest component first; the main good (index 0) wins ties.
  const byLargestPrice = prices
    .map((price, index) => ({ price, index }))
    .sort((a, b) => b.price - a.price || a.index - b.index);

  let residual = netMinor - allocatedMinor.reduce((sum, minor) => sum + minor, 0);
  for (const { index } of byLargestPrice) {
    if (residual === 0) break;
    if (residual > 0) {
      allocatedMinor[index] += residual;
      residual = 0;
    } else {
      const taken = Math.min(allocatedMinor[index], -residual);
      allocatedMinor[index] -= taken;
      residual += taken;
    }
  }

  return allocatedMinor.map((minor) => minor / factor);
}

/** One tax category row drawn out of a line's chargeable amount. */
export interface OrderTaxCategoryShare {
  category: TaxCategory;
  ratePercent: number;
  taxableAmount: number;
  taxAmount: number;
}

/** A line's total extracted tax plus its per-category breakdown. */
export interface OrderTaxBreakdown {
  totalTax: number;
  categories: OrderTaxCategoryShare[];
}

const UNCHARGED_STATUSES = new Set<string>(unchargedBillingStatusEnums);

/** The per-category tax drawn out of one order line at current rates. */
function lineTaxBreakdown(
  order: OrderLineForTax,
  goodCategoryById: Map<string, GoodsTaxCategory | undefined>,
  context: SettlementTaxContext,
): OrderTaxBreakdown {
  const currency = context.currency;
  if (order.billingStatus && UNCHARGED_STATUSES.has(order.billingStatus)) {
    return { totalTax: 0, categories: [] };
  }

  if (order.components?.length) {
    const amounts = componentAmounts(order.components, order.orderNetPrice ?? 0, currency);
    const byCategory = new Map<
      TaxCategory,
      { taxableAmount: number; taxAmount: number }
    >();
    let totalTax = 0;
    order.components.forEach((component, index) => {
      const category =
        component.taxCategory ??
        (component.businessGoodId
          ? goodCategoryById.get(String(component.businessGoodId))
          : undefined);
      const rate = category ? (context.taxConfig[category] ?? 0) : 0;
      const amount = amounts[index] ?? 0;
      const tax = extractedTax(amount, rate, currency);
      totalTax += tax;
      if (!category) return;
      const key = category as TaxCategory;
      const current = byCategory.get(key) ?? { taxableAmount: 0, taxAmount: 0 };
      current.taxableAmount += amount;
      current.taxAmount += tax;
      byCategory.set(key, current);
    });
    return {
      totalTax: roundToMinorUnit(totalTax, currency),
      categories: [...byCategory.entries()].map(([category, totals]) => ({
        category,
        ratePercent: context.taxConfig[category] ?? 0,
        taxableAmount: roundToMinorUnit(totals.taxableAmount, currency),
        taxAmount: roundToMinorUnit(totals.taxAmount, currency),
      })),
    };
  }

  const category = goodCategoryById.get(String(order.businessGoodId));
  if (!category) return { totalTax: 0, categories: [] };
  const rate = context.taxConfig[category] ?? 0;
  const net = order.orderNetPrice ?? 0;
  const tax = extractedTax(net, rate, currency);
  if (net <= 0 && tax <= 0) return { totalTax: tax, categories: [] };
  return {
    totalTax: tax,
    categories: [
      {
        category,
        ratePercent: rate,
        taxableAmount: roundToMinorUnit(net, currency),
        taxAmount: tax,
      },
    ],
  };
}

/**
 * Tax each order line records, keyed by order id, together with the
 * per-category breakdown on its chargeable amount. A line with components
 * taxes each component at its frozen category's rate (falling back to the
 * component good's current category when the frozen snapshot has none); a
 * line without components uses its main good's current tax category rate on
 * the whole final net price. Uncharged lines draw zero.
 */
export async function orderTaxBreakdownsForSettlement(
  orders: readonly OrderLineForTax[],
  context: SettlementTaxContext,
  session?: ClientSession,
): Promise<Map<string, OrderTaxBreakdown>> {
  const goodIds = new Set<string>();
  for (const order of orders) {
    if (
      order.billingStatus &&
      UNCHARGED_STATUSES.has(order.billingStatus)
    ) {
      continue;
    }
    if (!order.components?.length) {
      goodIds.add(String(order.businessGoodId));
      continue;
    }
    for (const component of order.components) {
      if (!component.taxCategory && component.businessGoodId) {
        goodIds.add(String(component.businessGoodId));
      }
    }
  }

  // Include soft-deleted goods: a deleted good still carries the category
  // its already-sent lines tax at.
  const goods = goodIds.size
    ? await BusinessGood.find(
        withSoftDeleteFilter(
          { _id: { $in: [...goodIds].map((id) => new Types.ObjectId(id)) } },
          true,
        ),
      )
        .select("taxCategory")
        .session(session ?? null)
        .lean<{ _id: Types.ObjectId; taxCategory?: GoodsTaxCategory }[]>()
    : [];
  const categoryByGoodId = new Map(
    goods.map((good) => [String(good._id), good.taxCategory]),
  );

  const breakdowns = new Map<string, OrderTaxBreakdown>();
  for (const order of orders) {
    breakdowns.set(
      String(order._id),
      lineTaxBreakdown(order, categoryByGoodId, context),
    );
  }
  return breakdowns;
}

/**
 * The tax each order line records at settlement, keyed by order id. A line
 * with components taxes each component at its frozen category's rate (the
 * rate itself reads from the tax configuration now). A line without
 * components keeps the previous behaviour: its good's current tax category
 * rate applied to its whole final net price; a good with no category (or a
 * missing rate) records 0, and void/invitation lines are untaxed.
 */
export async function orderTaxesForSettlement(
  orders: readonly OrderLineForTax[],
  context: SettlementTaxContext,
  session?: ClientSession,
): Promise<Map<string, number>> {
  const breakdowns = await orderTaxBreakdownsForSettlement(
    orders,
    context,
    session,
  );
  const taxes = new Map<string, number>();
  for (const [orderId, breakdown] of breakdowns) {
    taxes.set(orderId, breakdown.totalTax);
  }
  return taxes;
}
