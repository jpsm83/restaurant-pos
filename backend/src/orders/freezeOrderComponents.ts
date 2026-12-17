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
 * Returns each input line with its frozen `components` attached, so callers
 * consume the components structurally instead of index-aligning a parallel
 * array.
 */

import { type ClientSession, Types } from "mongoose";
import type { IOrderComponent } from "restaurant-pos-packages/interfaces/IOrder";

import BusinessGood from "../models/businessGood.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { lineGoodIds, type LineGoods } from "./lineGoodIds.ts";

export async function freezeOrderComponents<Line extends LineGoods>(params: {
  lines: Line[];
  businessId: Types.ObjectId | string;
  session?: ClientSession;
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

  return params.lines.map((line) => ({
    ...line,
    components: lineGoodIds(line).map((id) => {
      const good = goodById.get(String(id));
      if (!good) {
        throw new Error(
          `BusinessGood not found for this business: ${String(id)}`,
        );
      }
      return {
        businessGoodId: new Types.ObjectId(String(id)),
        sellingPrice: good.sellingPrice,
        ...(good.taxCategory ? { taxCategory: good.taxCategory } : {}),
      };
    }),
  }));
}
