/**
 * Venue subcategory tree: seed the platform defaults on first read, then
 * return active nodes grouped by sellable main category with siblings
 * ordered by label.
 */
import { Types, type ClientSession } from "mongoose";
import {
  DEFAULT_SUBCATEGORY_SEEDS,
  sellableMainCategoriesEnums,
  type SellableMainCategory,
} from "restaurant-pos-packages/enums";
import type {
  ISubcategory,
  SubcategoryTree,
  SubcategoryTreeNode,
} from "restaurant-pos-packages/interfaces/ISubcategory";
import Subcategory from "../models/subcategory.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { isDuplicateKeyError } from "../mongo/duplicateKey.ts";

export type { SubcategoryTree, SubcategoryTreeNode };

type StoredNode = {
  _id: Types.ObjectId | string;
  label: string;
  mainCategory: SellableMainCategory;
  parentId?: Types.ObjectId | string | null;
  seeded?: boolean;
};

export function serializeNode(node: StoredNode): Omit<SubcategoryTreeNode, "children"> {
  return {
    id: String(node._id),
    label: node.label,
    mainCategory: node.mainCategory,
    parentId: node.parentId ? String(node.parentId) : null,
    seeded: node.seeded === true,
  };
}

export async function seedDefaultSubcategories(
  businessId: Types.ObjectId | string,
  session?: ClientSession,
): Promise<void> {
  const venueId = new Types.ObjectId(String(businessId));

  for (const mainCategory of sellableMainCategoriesEnums) {
    for (const label of DEFAULT_SUBCATEGORY_SEEDS[mainCategory]) {
      const existing = await Subcategory.findOne(
        withSoftDeleteFilter({
          businessId: venueId,
          mainCategory,
          parentId: null,
          label,
          seeded: true,
        }),
      )
        .session(session ?? null)
        .select("_id")
        .lean();
      if (existing) continue;

      try {
        const doc = {
          businessId: venueId,
          mainCategory,
          label,
          parentId: null,
          seeded: true,
        } satisfies Partial<ISubcategory>;
        if (session) {
          await Subcategory.create([doc], { session });
        } else {
          await Subcategory.create(doc);
        }
      } catch (error) {
        if (!isDuplicateKeyError(error)) throw error;
      }
    }
  }
}

function buildChildren(
  nodes: StoredNode[],
  parentId: string | null,
): SubcategoryTreeNode[] {
  return nodes
    .filter((node) => (node.parentId ? String(node.parentId) : null) === parentId)
    .sort((a, b) => a.label.localeCompare(b.label))
    .map((node) => ({
      ...serializeNode(node),
      children: buildChildren(nodes, String(node._id)),
    }));
}

export function groupSubcategoryTree(nodes: StoredNode[]): SubcategoryTree {
  return {
    categories: sellableMainCategoriesEnums.map((mainCategory) => ({
      mainCategory,
      nodes: buildChildren(
        nodes.filter((node) => node.mainCategory === mainCategory),
        null,
      ),
    })),
  };
}

export async function readSubcategoryTree(
  businessId: Types.ObjectId | string,
  session?: ClientSession,
): Promise<SubcategoryTree> {
  await seedDefaultSubcategories(businessId, session);
  const nodes = await Subcategory.find(
    withSoftDeleteFilter({
      businessId: new Types.ObjectId(String(businessId)),
    }),
  )
    .session(session ?? null)
    .select("label mainCategory parentId seeded")
    .lean<StoredNode[]>();
  return groupSubcategoryTree(nodes);
}
