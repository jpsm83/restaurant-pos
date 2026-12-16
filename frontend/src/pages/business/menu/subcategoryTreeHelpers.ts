/**
 * Flattened reads over the subcategory tree: every node under a main
 * category, depth-first.
 */
import type { SellableMainCategory } from "restaurant-pos-packages/enums";

import type {
  SubcategoryTree,
  SubcategoryTreeNode,
} from "@/services/subcategories/subcategoriesService";

export function flattenNodes(
  nodes: SubcategoryTreeNode[],
): SubcategoryTreeNode[] {
  return nodes.flatMap((node) => [node, ...flattenNodes(node.children)]);
}

export function nodesForCategory(
  tree: SubcategoryTree | undefined,
  mainCategory: SellableMainCategory,
): SubcategoryTreeNode[] {
  const category = tree?.categories.find(
    (entry) => entry.mainCategory === mainCategory,
  );
  return category ? flattenNodes(category.nodes) : [];
}
