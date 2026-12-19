/**
 * The goods on an order line, in order: the main good first, then one entry
 * per add-on occurrence (the same add-on twice counts twice). Shared by the
 * modules that freeze, cost, validate or deplete a line's goods so the
 * line shape lives in one place.
 */

import { Types } from "mongoose";

export interface LineGoods {
  businessGoodId?: Types.ObjectId | string;
  addOns?: Array<Types.ObjectId | string>;
}

export function lineGoodIds<
  Id extends Types.ObjectId | string | { _id: Types.ObjectId | string },
>(line: { businessGoodId?: Id; addOns?: Id[] }): Id[] {
  return [line.businessGoodId, ...(line.addOns ?? [])].filter(
    (id): id is Id => Boolean(id),
  );
}
