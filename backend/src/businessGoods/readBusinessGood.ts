/**
 * Read and serialize venue business goods. Hydrates legacy available/deliveryTime
 * documents on first read. Legacy available=false becomes Manually unavailable
 * with no work-day stamp so a later auto-clear (#375) leaves it sticky.
 * Projections omit composition, cost, and allergens, and do not invent missing
 * tax category or preparation time.
 */
import { Types } from "mongoose";
import {
  compareAccessLayers,
  type AccessLayer,
} from "restaurant-pos-packages/access";
import type { AvailabilityState, SellableMainCategory } from "restaurant-pos-packages/enums";
import type {
  IBusinessGood,
  ManagerBusinessGoodView,
  StaffBusinessGoodView,
} from "restaurant-pos-packages/interfaces/IBusinessGood";
import type { ISubcategory } from "restaurant-pos-packages/interfaces/ISubcategory";

import BusinessGood from "../models/businessGood.ts";
import Subcategory from "../models/subcategory.ts";

export type StoredBusinessGood = IBusinessGood & { _id: Types.ObjectId };

export function isManagerOrAbove(layer: AccessLayer): boolean {
  return compareAccessLayers(layer, "manager") >= 0;
}

/**
 * Day-of availability for a stored document. Legacy rows with only `available`
 * map false to Manually unavailable (no work-day stamp) and anything else to
 * Available. Pure: does not write.
 */
export function deriveAvailability(
  doc: Pick<StoredBusinessGood, "availability" | "available">,
): AvailabilityState {
  if (doc.availability) {
    return doc.availability as AvailabilityState;
  }
  return doc.available === false ? "Manually unavailable" : "Available";
}

export async function hydrateLegacyGood(
  doc: StoredBusinessGood,
): Promise<StoredBusinessGood> {
  const set: Record<string, unknown> = {};
  if (!doc.availability) {
    set.availability = deriveAvailability(doc);
  }
  if (doc.preparationTime == null && typeof doc.deliveryTime === "number") {
    set.preparationTime = doc.deliveryTime;
  }
  if (Object.keys(set).length === 0) {
    return doc;
  }
  await BusinessGood.updateOne({ _id: doc._id }, { $set: set });
  return { ...doc, ...set };
}

export async function loadSubcategoryMap(
  ids: Array<Types.ObjectId | string | undefined>,
): Promise<Map<string, ISubcategory & { _id: Types.ObjectId }>> {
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
  const nodes = await Subcategory.find({
    _id: { $in: unique.map((id) => new Types.ObjectId(id)) },
  }).lean<Array<ISubcategory & { _id: Types.ObjectId }>>();
  return new Map(nodes.map((node) => [String(node._id), node]));
}

function subcategoryRef(
  doc: StoredBusinessGood,
  node: (ISubcategory & { _id: Types.ObjectId }) | undefined,
) {
  return {
    id: node ? String(node._id) : doc.subcategoryId ? String(doc.subcategoryId) : "",
    label: node?.label ?? doc.subCategory ?? "",
    mainCategory: (node?.mainCategory ??
      doc.mainCategory) as SellableMainCategory,
  };
}

export function toManagerView(
  doc: StoredBusinessGood,
  node: (ISubcategory & { _id: Types.ObjectId }) | undefined,
): ManagerBusinessGoodView {
  const subcategory = subcategoryRef(doc, node);
  const view: ManagerBusinessGoodView = {
    id: String(doc._id),
    name: doc.name,
    keyword: doc.keyword,
    mainCategory: doc.mainCategory,
    subcategory,
    sellingPrice: doc.sellingPrice,
    onMenu: doc.onMenu,
    addOn: doc.addOn === true,
    availability: deriveAvailability(doc),
  };
  if (doc.taxCategory) {
    view.taxCategory = doc.taxCategory;
  }
  if (doc.preparationTime != null) {
    view.preparationTime = doc.preparationTime;
  }
  if (doc.description) {
    view.description = doc.description;
  }
  return view;
}

export function toStaffView(
  doc: StoredBusinessGood,
  node: (ISubcategory & { _id: Types.ObjectId }) | undefined,
): StaffBusinessGoodView {
  const view: StaffBusinessGoodView = {
    id: String(doc._id),
    name: doc.name,
    mainCategory: doc.mainCategory,
    subcategoryLabel: node?.label ?? doc.subCategory ?? "",
    sellingPrice: doc.sellingPrice,
    addOn: doc.addOn === true,
    availability: deriveAvailability(doc),
  };
  if (doc.preparationTime != null) {
    view.preparationTime = doc.preparationTime;
  }
  if (doc.description) {
    view.description = doc.description;
  }
  return view;
}

export function projectGood(
  doc: StoredBusinessGood,
  node: (ISubcategory & { _id: Types.ObjectId }) | undefined,
  manager: boolean,
): ManagerBusinessGoodView | StaffBusinessGoodView {
  return manager ? toManagerView(doc, node) : toStaffView(doc, node);
}
