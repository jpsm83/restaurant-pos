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
import type { ChoiceGroupView } from "restaurant-pos-packages/interfaces/IChoiceGroup";
import type { ISubcategory } from "restaurant-pos-packages/interfaces/ISubcategory";

import BusinessGood from "../models/businessGood.ts";
import Subcategory from "../models/subcategory.ts";
import {
  imagesFromLegacyUrls,
  toImageViews,
  type StoredGoodImage,
} from "./goodImages.ts";

export type StoredBusinessGood = IBusinessGood & { _id: Types.ObjectId };

export const BUSINESS_GOOD_NOT_FOUND = "Business good not found!";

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
  const unset: Record<string, ""> = {};
  if (!doc.availability) {
    set.availability = deriveAvailability(doc);
  }
  if (doc.preparationTime == null && typeof doc.deliveryTime === "number") {
    set.preparationTime = doc.deliveryTime;
  }
  if ((!doc.images || doc.images.length === 0) && doc.imagesUrl?.length) {
    const images = imagesFromLegacyUrls(doc.imagesUrl);
    if (images) {
      set.images = images;
      unset.imagesUrl = "";
    }
  }
  if (Object.keys(set).length === 0 && Object.keys(unset).length === 0) {
    return doc;
  }
  const update: Record<string, unknown> = {};
  if (Object.keys(set).length > 0) update.$set = set;
  if (Object.keys(unset).length > 0) update.$unset = unset;
  await BusinessGood.updateOne({ _id: doc._id }, update);
  const next = { ...doc, ...set } as StoredBusinessGood;
  if (unset.imagesUrl !== undefined) {
    delete next.imagesUrl;
  }
  return next;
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

/** A simple good carries neither recipe ingredients nor combo members. */
function isSimpleGood(doc: StoredBusinessGood): boolean {
  return !(doc.ingredients?.length) && !(doc.setMenuIds?.length);
}

export function toManagerView(
  doc: StoredBusinessGood,
  node: (ISubcategory & { _id: Types.ObjectId }) | undefined,
  choiceGroups: ChoiceGroupView[] = [],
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
    simple: isSimpleGood(doc),
    availability: deriveAvailability(doc),
    images: toImageViews(doc.images as StoredGoodImage[] | undefined),
    choiceGroups,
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
  if (
    view.availability === "Manually unavailable" &&
    typeof doc.manualUnavailableWorkDay === "string" &&
    doc.manualUnavailableWorkDay.length > 0
  ) {
    view.manualUnavailableWorkDay = doc.manualUnavailableWorkDay;
  }
  if (doc.deleted === true) {
    view.deleted = true;
  }
  return view;
}

export function toStaffView(
  doc: StoredBusinessGood,
  node: (ISubcategory & { _id: Types.ObjectId }) | undefined,
  choiceGroups: ChoiceGroupView[] = [],
): StaffBusinessGoodView {
  const view: StaffBusinessGoodView = {
    id: String(doc._id),
    name: doc.name,
    mainCategory: doc.mainCategory,
    subcategoryLabel: node?.label ?? doc.subCategory ?? "",
    sellingPrice: doc.sellingPrice,
    addOn: doc.addOn === true,
    simple: isSimpleGood(doc),
    availability: deriveAvailability(doc),
    images: toImageViews(doc.images as StoredGoodImage[] | undefined),
    choiceGroups,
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
  choiceGroups: ChoiceGroupView[] = [],
): ManagerBusinessGoodView | StaffBusinessGoodView {
  return manager
    ? toManagerView(doc, node, choiceGroups)
    : toStaffView(doc, node, choiceGroups);
}
