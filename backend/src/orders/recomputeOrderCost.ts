/**
 * Server cost of an order line: the stored cost of the main good plus each
 * add-on occurrence. A missing good or a missing `costPrice` counts as zero.
 * Recipe derivation of that stored cost stays on row 6.5.
 */

import { type ClientSession, Types } from "mongoose";

import BusinessGood from "../models/businessGood.ts";
import { lineGoodIds, type LineGoods } from "./lineGoodIds.ts";

export async function recomputeOrderCosts(params: {
  lines: LineGoods[];
  session?: ClientSession;
}): Promise<number[]> {
  const unique = [
    ...new Set(params.lines.flatMap(lineGoodIds).map((id) => String(id))),
  ];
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

  return params.lines.map((line) =>
    lineGoodIds(line).reduce<number>(
      (total, id) => total + (costById.get(String(id)) ?? 0),
      0,
    ),
  );
}
