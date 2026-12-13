/**
 * Validate a draft order line's goods and choice selections against a venue.
 *
 * The main good and every add-on must be an active good of the business, and
 * the choice selections must be valid for the main good's assigned groups.
 * Returns `true` or a human-readable refusal; the route maps it to a `400`
 * problem document.
 */
import { Types } from "mongoose";
import type { IChoiceSelection } from "restaurant-pos-packages/interfaces/IChoiceGroup";

import { validateChoiceSelections } from "../businessGoods/choiceGroups.ts";
import BusinessGood from "../models/businessGood.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";

export interface DraftLineGoods {
  businessGoodId: Types.ObjectId;
  addOns?: Types.ObjectId[];
  choiceSelections?: IChoiceSelection[];
}

export async function validateDraftLine(params: {
  businessId: Types.ObjectId;
  goods: DraftLineGoods;
}): Promise<true | string> {
  const ids = [params.goods.businessGoodId, ...(params.goods.addOns ?? [])];
  const unique = [...new Set(ids.map((id) => String(id)))];
  const found = await BusinessGood.find(
    withSoftDeleteFilter({
      _id: { $in: unique.map((id) => new Types.ObjectId(id)) },
      businessId: params.businessId,
    }),
  )
    .select("_id")
    .lean();

  if (found.length !== unique.length) {
    return "BusinessGood not found for this business!";
  }

  return validateChoiceSelections({
    businessGoodId: params.goods.businessGoodId,
    businessId: params.businessId,
    selections: params.goods.choiceSelections,
  });
}
