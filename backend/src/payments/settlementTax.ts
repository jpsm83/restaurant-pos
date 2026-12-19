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
  isUnchargedBillingStatus,
  taxCategoriesEnums,
  type GoodsTaxCategory,
  type TaxCategory,
} from "restaurant-pos-packages/enums";
import { roundToMinorUnit } from "./billBalance.ts";
import type { ITaxConfiguration } from "restaurant-pos-packages/interfaces/IBusiness";
import type { IOrderComponent } from "restaurant-pos-packages/interfaces/IOrder";
import { loadBusinessGoodsByIds } from "../businessGoods/loadBusinessGoodsByIds.ts";
import Business from "../models/business.ts";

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
  session: ClientSession | null,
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

export interface StampedOrderForTax extends OrderLineForTax {
  orderTaxAmount?: number;
  orderTaxBreakdown?: OrderTaxCategoryShare[];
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

interface CategoryTotals {
  taxableAmount: number;
  taxAmount: number;
}

/** Convert accumulated category totals to rounded breakdown rows. */
function categoryShares(
  byCategory: ReadonlyMap<TaxCategory, CategoryTotals>,
  context: SettlementTaxContext,
): OrderTaxCategoryShare[] {
  return [...byCategory.entries()].map(([category, totals]) => ({
    category,
    ratePercent: context.taxConfig[category] ?? 0,
    taxableAmount: roundToMinorUnit(totals.taxableAmount, context.currency),
    taxAmount: roundToMinorUnit(totals.taxAmount, context.currency),
  }));
}

/** Add a taxable amount and its extracted tax to a category's running total. */
function addCategoryTotal(
  byCategory: Map<TaxCategory, CategoryTotals>,
  category: TaxCategory,
  taxableAmount: number,
  taxAmount: number,
): void {
  const current = byCategory.get(category) ?? {
    taxableAmount: 0,
    taxAmount: 0,
  };
  current.taxableAmount += taxableAmount;
  current.taxAmount += taxAmount;
  byCategory.set(category, current);
}

/**
 * Per-category tax on a component-based line: each component taxes at its
 * frozen category's current rate, falling back to the component good's current
 * category when the frozen snapshot has none.
 */
function componentTaxBreakdown(
  order: OrderLineForTax,
  goodCategoryById: ReadonlyMap<string, GoodsTaxCategory | undefined>,
  context: SettlementTaxContext,
): OrderTaxBreakdown {
  const components = order.components ?? [];
  const amounts = componentAmounts(
    components,
    order.orderNetPrice ?? 0,
    context.currency,
  );
  const byCategory = new Map<TaxCategory, CategoryTotals>();
  let totalTax = 0;

  components.forEach((component, index) => {
    const category =
      component.taxCategory ??
      (component.businessGoodId
        ? goodCategoryById.get(String(component.businessGoodId))
        : undefined);
    const rate = category ? (context.taxConfig[category] ?? 0) : 0;
    const amount = amounts[index] ?? 0;
    const tax = extractedTax(amount, rate, context.currency);
    totalTax += tax;
    if (category) addCategoryTotal(byCategory, category, amount, tax);
  });

  return {
    totalTax: roundToMinorUnit(totalTax, context.currency),
    categories: categoryShares(byCategory, context),
  };
}

/** Per-category tax on a componentless line: its main good's current rate. */
function mainGoodTaxBreakdown(
  order: OrderLineForTax,
  goodCategoryById: ReadonlyMap<string, GoodsTaxCategory | undefined>,
  context: SettlementTaxContext,
): OrderTaxBreakdown {
  const category = goodCategoryById.get(String(order.businessGoodId));
  if (!category) return { totalTax: 0, categories: [] };

  const net = order.orderNetPrice ?? 0;
  const rate = context.taxConfig[category] ?? 0;
  const tax = extractedTax(net, rate, context.currency);
  if (net <= 0 && tax <= 0) return { totalTax: tax, categories: [] };

  return {
    totalTax: tax,
    categories: [
      {
        category,
        ratePercent: rate,
        taxableAmount: roundToMinorUnit(net, context.currency),
        taxAmount: tax,
      },
    ],
  };
}

/** The per-category tax drawn out of one order line at current rates. */
function lineTaxBreakdown(
  order: OrderLineForTax,
  goodCategoryById: ReadonlyMap<string, GoodsTaxCategory | undefined>,
  context: SettlementTaxContext,
): OrderTaxBreakdown {
  if (isUnchargedBillingStatus(order.billingStatus)) {
    return { totalTax: 0, categories: [] };
  }
  return order.components?.length
    ? componentTaxBreakdown(order, goodCategoryById, context)
    : mainGoodTaxBreakdown(order, goodCategoryById, context);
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
  session: ClientSession | null,
): Promise<Map<string, OrderTaxBreakdown>> {
  const goodIds = new Set<string>();
  for (const order of orders) {
    if (isUnchargedBillingStatus(order.billingStatus)) {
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

  const goods = await loadBusinessGoodsByIds<{ taxCategory?: GoodsTaxCategory }>(
    goodIds,
    "taxCategory",
    session,
  );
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
 * A settled line's recorded tax breakdown: the stamped per-category shares
 * when present, or a fallback that attributes its stamped aggregate tax to
 * the resolved main/component category (or splits it by component amounts)
 * so legacy stamped tax never disappears from final documents.
 */
export function stampedOrderTaxBreakdown(
  order: StampedOrderForTax,
  goodCategoryById: ReadonlyMap<string, GoodsTaxCategory | undefined>,
  context: SettlementTaxContext,
): OrderTaxBreakdown | undefined {
  if (order.orderTaxBreakdown?.length) {
    return {
      totalTax:
        order.orderTaxAmount ??
        roundToMinorUnit(
          order.orderTaxBreakdown.reduce((sum, share) => sum + share.taxAmount, 0),
          context.currency,
        ),
      categories: order.orderTaxBreakdown,
    };
  }
  if (order.orderTaxAmount === undefined) return undefined;

  const stampedTax = roundToMinorUnit(order.orderTaxAmount, context.currency);
  const net = order.orderNetPrice ?? 0;
  /** Preserve stamping attribution even when no category resolves. */
  const unresolvedStampedTax = (): OrderTaxBreakdown => ({
    totalTax: stampedTax,
    categories: [
      {
        category: "Food",
        ratePercent: context.taxConfig.Food ?? 0,
        taxableAmount: roundToMinorUnit(net, context.currency),
        taxAmount: stampedTax,
      },
    ],
  });
  const components = order.components ?? [];
  if (components.length) {
    const amounts = componentAmounts(
      components,
      order.orderNetPrice ?? 0,
      context.currency,
    );
    const weights = new Map<TaxCategory, number>();
    components.forEach((component, index) => {
      const category =
        component.taxCategory ??
        (component.businessGoodId
          ? goodCategoryById.get(String(component.businessGoodId))
          : undefined);
      if (!category) return;
      weights.set(category, (weights.get(category) ?? 0) + (amounts[index] ?? 0));
    });
    if (weights.size === 0) return unresolvedStampedTax();

    const entries = [...weights.entries()];
    const factor = 10 ** currencyMinorUnitDigits(context.currency);
    const stampedMinor = Math.round(stampedTax * factor);
    const totalWeight = entries.reduce((sum, [, weight]) => sum + weight, 0);
    const allocated =
      totalWeight <= 0
        ? entries.map((_, index) => (index === 0 ? stampedMinor : 0))
        : entries.map(([, weight]) =>
            Math.round((stampedMinor * weight) / totalWeight),
          );
    const byLargest = entries
      .map(([, weight], index) => ({ weight, index }))
      .sort((a, b) => b.weight - a.weight || a.index - b.index);
    let residual =
      stampedMinor - allocated.reduce((sum, minor) => sum + minor, 0);
    for (const { index } of byLargest) {
      if (residual === 0) break;
      allocated[index] += residual;
      residual = 0;
    }

    return {
      totalTax: stampedTax,
      categories: entries.map(([category, weight], index) => ({
        category,
        ratePercent: context.taxConfig[category] ?? 0,
        taxableAmount: roundToMinorUnit(weight, context.currency),
        taxAmount: (allocated[index] ?? 0) / factor,
      })),
    };
  }

  const category = goodCategoryById.get(String(order.businessGoodId));
  if (!category) return unresolvedStampedTax();
  return {
    totalTax: stampedTax,
    categories: [
      {
        category,
        ratePercent: context.taxConfig[category] ?? 0,
        taxableAmount: roundToMinorUnit(net, context.currency),
        taxAmount: stampedTax,
      },
    ],
  };
}

/** Total tax each order line records at settlement, keyed by order id. */
export async function orderTaxesForSettlement(
  orders: readonly OrderLineForTax[],
  context: SettlementTaxContext,
  session: ClientSession | null,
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
