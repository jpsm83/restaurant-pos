/**
 * Server cost of an order line: the stored cost of the main good plus each
 * add-on occurrence. A missing good or a missing `costPrice` counts as zero.
 * Recipe derivation of that stored cost stays on row 6.5.
 */

import { type ClientSession, Types } from "mongoose";

import BusinessGood from "../models/businessGood.ts";

export interface CostedLine {
  businessGoodId?: Types.ObjectId | string;
  addOns?: Array<Types.ObjectId | string>;
}

export async function recomputeOrderCosts(params: {
  lines: CostedLine[];
  session?: ClientSession;
}): Promise<number[]> {
  const ids = params.lines.flatMap((line) => [
    line.businessGoodId,
    ...(line.addOns ?? []),
  ]);
  const unique = [...new Set(ids.filter(Boolean).map((id) => String(id)))];
  const goods = unique.length
    ? await BusinessGood.find({
        _id: { $in: unique.map((id) => new Types.ObjectId(id)) },
      })
        .select("costPrice")
        .setOptions({ includeDeleted: true })
        .session(params.session ?? null)
        .lean()
    : [];
  const costById = new Map(
    goods.map((good) => [String(good._id), good.costPrice ?? 0]),
  );

  return params.lines.map((line) => {
    const parts = [line.businessGoodId, ...(line.addOns ?? [])].filter(Boolean);
    return parts.reduce<number>(
      (total, id) => total + (costById.get(String(id)) ?? 0),
      0,
    );
  });
}
