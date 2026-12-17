/**
 * Server-owned price components frozen at send: one component for the main
 * good and one per add-on occurrence, each with the good's selling price and
 * tax category as they read at send. Drafts carry no components — prices are
 * the client's estimate until send freezes them — and a later catalogue
 * change to a good's price or tax category never alters a sent order's
 * components. Goods are scoped to the order's business (soft-deleted goods
 * included: a deleted good still freezes the price it sold at); a referenced
 * good that is not found for the business throws rather than freezing an
 * invented component.
 */

import { type ClientSession, Types } from "mongoose";
import type { IOrderComponent } from "restaurant-pos-packages/interfaces/IOrder";

import BusinessGood from "../models/businessGood.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";

export interface ComponentLine {
  businessGoodId?: Types.ObjectId | string;
  addOns?: Array<Types.ObjectId | string>;
}

const componentIds = (line: ComponentLine): Array<Types.ObjectId | string> =>
  [line.businessGoodId, ...(line.addOns ?? [])].filter(
    (id): id is Types.ObjectId | string => Boolean(id),
  );

export async function freezeOrderComponents(params: {
  lines: ComponentLine[];
  businessId: Types.ObjectId | string;
  session?: ClientSession;
}): Promise<IOrderComponent[][]> {
  const unique = [
    ...new Set(params.lines.flatMap(componentIds).map((id) => String(id))),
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

  return params.lines.map((line) =>
    componentIds(line).map((id) => {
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
  );
}
