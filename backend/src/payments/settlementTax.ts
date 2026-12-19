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

/** The frozen component fields settlement tax reads. */
export type OrderComponentForTax = Pick<
  IOrderComponent,
  "sellingPrice" | "taxCategory"
>;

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

/** Sum of the tax drawn from each component at its own category's rate. */
function componentLineTax(
  components: readonly OrderComponentForTax[],
  netPrice: number,
  context: SettlementTaxContext,
): number {
  const amounts = componentAmounts(components, netPrice, context.currency);
  const tax = components.reduce((sum, component, index) => {
    const rate = component.taxCategory
      ? (context.taxConfig[component.taxCategory] ?? 0)
      : 0;
    return sum + extractedTax(amounts[index], rate, context.currency);
  }, 0);
  return roundToMinorUnit(tax, context.currency);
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
  session: ClientSession,
): Promise<Map<string, number>> {
  const taxes = new Map<string, number>();
  const legacyOrders = orders.filter((order) => !order.components?.length);
  const goodIds = [
    ...new Set(legacyOrders.map((order) => String(order.businessGoodId))),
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
    if (order.components?.length) {
      taxes.set(
        String(order._id),
        componentLineTax(
          order.components,
          order.orderNetPrice ?? 0,
          context,
        ),
      );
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
