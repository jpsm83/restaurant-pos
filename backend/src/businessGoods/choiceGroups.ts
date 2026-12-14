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
  IChoiceSelection,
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

/**
 * Validate an order line's choice selections against the groups a good offers.
 *
 * Pure rule: takes the good's assigned group ids and the already-loaded group
 * definitions (fetched by the caller) and checks every selection — only a
 * group the good offers, at most one choice per group, the chosen label is one
 * the group offers, and every required group is chosen (optional groups may
 * stay empty). Returns a typed outcome; the caller maps a failure to a `400`
 * problem document.
 */
export function validateChoiceSelections(input: {
  choiceGroupIds: string[];
  groups: ChoiceGroupView[];
  selections: IChoiceSelection[];
}): { ok: true } | { ok: false; detail: string } {
  const assignedIds = input.choiceGroupIds;
  const groupMap = new Map(input.groups.map((group) => [group.id, group]));
  const chosen = new Set<string>();

  // One choice per group, and only a group the good offers.
  for (const selection of input.selections) {
    const groupId = String(selection.choiceGroupId);
    if (!assignedIds.includes(groupId)) {
      return {
        ok: false,
        detail: "Choice group is not offered by this business good!",
      };
    }
    if (chosen.has(groupId)) {
      return { ok: false, detail: "Only one choice per group is allowed!" };
    }
    chosen.add(groupId);
  }

  // The group must resolve and the label must be one it offers.
  for (const selection of input.selections) {
    const groupId = String(selection.choiceGroupId);
    const group = groupMap.get(groupId);
    if (!group) {
      return { ok: false, detail: "Choice group not found in this venue!" };
    }
    const labels = group.choices.map((choice) => choice.label);
    if (!labels.includes(selection.choiceLabel)) {
      return {
        ok: false,
        detail: `Choice label '${selection.choiceLabel}' is not offered by group '${group.name}'!`,
      };
    }
  }

  // Every required group must be chosen.
  for (const groupId of assignedIds) {
    const group = groupMap.get(groupId);
    if (group?.required === true && !chosen.has(groupId)) {
      return {
        ok: false,
        detail: `Choice group '${group.name}' requires a choice!`,
      };
    }
  }

  return { ok: true };
}
