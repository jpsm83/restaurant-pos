/**
 * Server-owned price components frozen at send: one component for the main
 * good and one per add-on occurrence, each with the good's selling price and
 * tax category as they read at send. Both send paths freeze — the staff
 * draft→send (`sendBatch`) and immediate sends (`createOrders`, self-order /
 * delivery). Drafts carry no components — prices are the client's estimate
 * until send freezes them — and a later catalogue change to a good's price
 * or tax category never alters a sent order's components. Goods are scoped
 * to the order's business (soft-deleted goods included: a deleted good
 * still freezes the price it sold at); a referenced good that is not found
 * for the business throws rather than freezing an invented component.
 *
 * The staff send also passes `requireGrossMatch`: settlement allocates the
 * line net across components by their frozen prices, so the frozen sum must
 * be the gross the line was priced at. A catalogue price edit between draft
 * and send breaks that equality and the send is refused (re-add the items
 * at current prices) instead of taxing on a basis the line never sold at.
 * Immediate sends keep their legacy gross basis and do not opt in.
 *
 * Returns each input line with its frozen `components` attached, so callers
 * consume the components structurally instead of index-aligning a parallel
 * array.
 */

import { type ClientSession, Types } from "mongoose";
import type { IOrderComponent } from "restaurant-pos-packages/interfaces/IOrder";

import Business from "../models/business.ts";
import BusinessGood from "../models/businessGood.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { roundToMinorUnit } from "../payments/billBalance.ts";
import { lineGoodIds, type LineGoods } from "./lineGoodIds.ts";

/** A freeze refusal the caller maps to a client error, never a bare 500. */
export class FreezeOrderComponentsError extends Error {
  readonly detail: string;

  constructor(detail: string) {
    super(detail);
    this.name = "FreezeOrderComponentsError";
    this.detail = detail;
  }
}

const MISSING_GOOD_DETAIL =
  "An order references a good that does not exist for this business; remove and re-add it.";
const INVALID_PRICE_DETAIL =
  "An order references a good with an invalid price; remove and re-add it.";
const GROSS_MISMATCH_DETAIL =
  "Order prices do not match the current catalogue; remove and re-add the items at current prices.";

export async function freezeOrderComponents<
  Line extends LineGoods & { orderGrossPrice?: number },
>(params: {
  lines: Line[];
  businessId: Types.ObjectId | string;
  session?: ClientSession;
  /** Refuse when the frozen component sum is not the line's gross price. */
  requireGrossMatch?: boolean;
}): Promise<Array<Line & { components: IOrderComponent[] }>> {
  const unique = [
    ...new Set(params.lines.flatMap(lineGoodIds).map((id) => String(id))),
  ];
  const goods = unique.length
    ? await BusinessGood.find(
        withSoftDeleteFilter(
          {
            _id: { $in: unique.map((id) => new Types.ObjectId(id)) },
            businessId: new Types.ObjectId(String(params.businessId)),
          },
          true,
        ),
      )
        .select("sellingPrice taxCategory")
        .session(params.session ?? null)
        .lean()
    : [];
  const goodById = new Map(goods.map((good) => [String(good._id), good]));

  // A non-finite catalogue price would freeze a component settlement tax
  // cannot allocate (bulk writes bypass the model validators downstream).
  for (const good of goods) {
    if (!Number.isFinite(good.sellingPrice)) {
      throw new FreezeOrderComponentsError(INVALID_PRICE_DETAIL);
    }
  }

  const currency = params.requireGrossMatch
    ? ((await Business.findById(params.businessId)
        .select("currencyTrade")
        .session(params.session ?? null)
        .lean<{ currencyTrade?: string } | null>())?.currencyTrade ?? "")
    : "";

  return params.lines.map((line) => {
    const components = lineGoodIds(line).map((id) => {
      const good = goodById.get(String(id));
      if (!good) {
        throw new FreezeOrderComponentsError(MISSING_GOOD_DETAIL);
      }
      return {
        businessGoodId: new Types.ObjectId(String(id)),
        sellingPrice: good.sellingPrice,
        ...(good.taxCategory ? { taxCategory: good.taxCategory } : {}),
      };
    });

    if (params.requireGrossMatch) {
      const componentSum = components.reduce(
        (sum, component) => sum + component.sellingPrice,
        0,
      );
      if (
        roundToMinorUnit(componentSum, currency) !==
        roundToMinorUnit(line.orderGrossPrice ?? 0, currency)
      ) {
        throw new FreezeOrderComponentsError(GROSS_MISMATCH_DETAIL);
      }
    }

    return { ...line, components };
  });
}
