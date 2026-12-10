import type { Types } from "mongoose";
import type { SellableMainCategory } from "../enums.ts";

/**
 * A node in a venue's subcategory tree beneath one sellable main category.
 * Seeded nodes are platform-owned; the venue may add its own at any depth.
 */
export interface ISubcategory {
  _id?: Types.ObjectId | string;
  businessId: Types.ObjectId | string;
  mainCategory: SellableMainCategory;
  label: string;
  parentId?: Types.ObjectId | string | null;
  seeded: boolean;
  deleted?: boolean;
  deletedAt?: Date;
  deletedBy?: Types.ObjectId;
}

/** JSON tree node returned by the venue subcategory routes. */
export interface SubcategoryTreeNode {
  id: string;
  label: string;
  mainCategory: SellableMainCategory;
  parentId: string | null;
  seeded: boolean;
  children: SubcategoryTreeNode[];
}

/** JSON tree grouped by sellable main category. */
export interface SubcategoryTree {
  categories: Array<{
    mainCategory: SellableMainCategory;
    nodes: SubcategoryTreeNode[];
  }>;
}
