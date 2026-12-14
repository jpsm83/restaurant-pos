/**
 * Validate a draft order line's goods and choice selections against a venue.
 *
 * The single place that reads the database for line validation: it fetches the
 * main good and add-ons once (including the main good's choice-group ids) and
 * the referenced choice groups once, then delegates the choice rules to the
 * pure `validateChoiceSelections`. Returns a typed outcome; the caller maps a
 * failure to a `400` problem document.
 */
import { Types } from "mongoose";
import type {
  IChoiceGroup,
  IChoiceSelection,
} from "restaurant-pos-packages/interfaces/IChoiceGroup";

import { validateChoiceSelections } from "../businessGoods/choiceGroups.ts";
import BusinessGood from "../models/businessGood.ts";
import ChoiceGroup from "../models/choiceGroup.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";

export interface DraftLineGoods {
  businessGoodId: Types.ObjectId;
  addOns?: Types.ObjectId[];
  choiceSelections?: IChoiceSelection[];
}

export type DraftLineValidation =
  | { ok: true }
  | { ok: false; detail: string };

export async function validateDraftLine(params: {
  businessId: Types.ObjectId;
  goods: DraftLineGoods;
}): Promise<DraftLineValidation> {
  const ids = [params.goods.businessGoodId, ...(params.goods.addOns ?? [])];
  const unique = [...new Set(ids.map((id) => String(id)))];
  const goods = await BusinessGood.find(
    withSoftDeleteFilter({
      _id: { $in: unique.map((id) => new Types.ObjectId(id)) },
      businessId: params.businessId,
    }),
  )
    .select("_id choiceGroupIds")
    .lean<
      Array<{
        _id: Types.ObjectId;
        choiceGroupIds?: Array<Types.ObjectId | string>;
      }>
    >();

  if (goods.length !== unique.length) {
    return { ok: false, detail: "BusinessGood not found for this business!" };
  }

  const mainGood = goods.find(
    (good) => String(good._id) === String(params.goods.businessGoodId),
  );
  const choiceGroupIds = (mainGood?.choiceGroupIds ?? []).map((id) => String(id));

  const groups = (await ChoiceGroup.find(
    withSoftDeleteFilter({
      _id: { $in: choiceGroupIds.map((id) => new Types.ObjectId(id)) },
      businessId: params.businessId,
    }),
  )
    .select("name required choices")
    .lean()) as unknown as Array<
    Pick<IChoiceGroup, "name" | "required" | "choices"> & {
      _id: Types.ObjectId;
    }
  >;

  return validateChoiceSelections({
    choiceGroupIds,
    groups: groups.map((group) => ({
      id: String(group._id),
      name: group.name,
      required: group.required === true,
      choices: group.choices ?? [],
    })),
    selections: params.goods.choiceSelections ?? [],
  });
}
