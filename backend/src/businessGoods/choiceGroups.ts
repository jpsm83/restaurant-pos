/**
 * Resolve and hydrate choice-group assignments on business goods.
 *
 * Assignment order is the client order. Duplicates and groups from another
 * venue (or missing/soft-deleted groups) are rejected at write time. Reads
 * skip missing refs so a soft-deleted group does not break the catalogue.
 */
import { Types } from "mongoose";
import type {
  ChoiceGroupView,
  IChoiceGroup,
} from "restaurant-pos-packages/interfaces/IChoiceGroup";

import { badRequest } from "../errors/appError.ts";
import ChoiceGroup from "../models/choiceGroup.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";

export type StoredChoiceGroup = IChoiceGroup & { _id: Types.ObjectId };

export function serializeChoiceGroup(doc: StoredChoiceGroup): ChoiceGroupView {
  return {
    id: String(doc._id),
    name: doc.name,
    required: doc.required === true,
    choices: doc.choices.map((choice) => ({ label: choice.label })),
  };
}

/**
 * Validate an ordered assignment for a venue write. Returns ObjectIds in the
 * same order the client sent.
 */
export async function resolveChoiceGroupAssignment(
  businessId: string,
  choiceGroupIds: string[],
): Promise<Types.ObjectId[]> {
  if (choiceGroupIds.length === 0) {
    return [];
  }

  const seen = new Set<string>();
  for (let i = 0; i < choiceGroupIds.length; i += 1) {
    const id = choiceGroupIds[i]!;
    if (seen.has(id)) {
      throw badRequest("Invalid request", [
        {
          path: `choiceGroupIds.${i}`,
          message: "Each choice group may be assigned only once.",
        },
      ]);
    }
    seen.add(id);
  }

  const businessObjectId = new Types.ObjectId(businessId);
  const objectIds = choiceGroupIds.map((id) => new Types.ObjectId(id));
  const groups = await ChoiceGroup.find(
    withSoftDeleteFilter({
      _id: { $in: objectIds },
      businessId: businessObjectId,
    }),
  )
    .select("_id")
    .lean<Array<{ _id: Types.ObjectId }>>();

  const found = new Set(groups.map((group) => String(group._id)));
  for (let i = 0; i < choiceGroupIds.length; i += 1) {
    if (!found.has(choiceGroupIds[i]!)) {
      throw badRequest("Invalid request", [
        {
          path: `choiceGroupIds.${i}`,
          message: "Choice group not found in this venue.",
        },
      ]);
    }
  }

  return objectIds;
}

/** Load active choice groups by id into a map keyed by string id. */
export async function loadChoiceGroupMap(
  ids: Array<Types.ObjectId | string | undefined>,
): Promise<Map<string, ChoiceGroupView>> {
  const unique = [
    ...new Set(
      ids
        .filter((id): id is Types.ObjectId | string => id != null && id !== "")
        .map((id) => String(id)),
    ),
  ];
  if (unique.length === 0) {
    return new Map();
  }

  const groups = await ChoiceGroup.find(
    withSoftDeleteFilter({
      _id: { $in: unique.map((id) => new Types.ObjectId(id)) },
    }),
  ).lean<StoredChoiceGroup[]>();

  return new Map(
    groups.map((group) => [String(group._id), serializeChoiceGroup(group)]),
  );
}

/** Project assigned groups in stored order; skip missing refs. */
export function choiceGroupsInOrder(
  ids: Array<Types.ObjectId | string> | undefined,
  map: Map<string, ChoiceGroupView>,
): ChoiceGroupView[] {
  if (!ids || ids.length === 0) {
    return [];
  }
  const views: ChoiceGroupView[] = [];
  for (const id of ids) {
    const view = map.get(String(id));
    if (view) {
      views.push(view);
    }
  }
  return views;
}
