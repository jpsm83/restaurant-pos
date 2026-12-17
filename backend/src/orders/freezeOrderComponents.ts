/**
 * Server-owned price components frozen at send: one component for the main
 * good and one per add-on occurrence, each with the good's selling price and
 * tax category as they read at send. Drafts carry no components — prices are
 * the client's estimate until send freezes them — and a later catalogue
 * change to a good's price or tax category never alters a sent order's
 * components. A missing good freezes as a zero price with no category.
 */

import { type ClientSession, Types } from "mongoose";
import type { IOrderComponent } from "restaurant-pos-packages/interfaces/IOrder";

import BusinessGood from "../models/businessGood.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";

export interface ComponentLine {
  businessGoodId?: Types.ObjectId | string;
  addOns?: Array<Types.ObjectId | string>;
}

export async function freezeOrderComponents(params: {
  lines: ComponentLine[];
  session?: ClientSession;
}): Promise<IOrderComponent[][]> {
  const ids = params.lines.flatMap((line) => [
    line.businessGoodId,
    ...(line.addOns ?? []),
  ]);
  const unique = [...new Set(ids.filter(Boolean).map((id) => String(id)))];
  const goods = unique.length
    ? await BusinessGood.find(
        withSoftDeleteFilter(
          { _id: { $in: unique.map((id) => new Types.ObjectId(id)) } },
          true,
        ),
      )
        .select("sellingPrice taxCategory")
        .session(params.session ?? null)
        .lean()
    : [];
  const goodById = new Map(goods.map((good) => [String(good._id), good]));

  return params.lines.map((line) => {
    const parts = [line.businessGoodId, ...(line.addOns ?? [])].filter(Boolean);
    return parts.map((id) => {
      const good = goodById.get(String(id));
      return {
        businessGoodId: new Types.ObjectId(String(id)),
        sellingPrice: good?.sellingPrice ?? 0,
        ...(good?.taxCategory ? { taxCategory: good.taxCategory } : {}),
      };
    });
  });
}
