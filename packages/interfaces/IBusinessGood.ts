import type { Types } from "mongoose";
import type {
  AvailabilityState,
  GoodsTaxCategory,
  SellableMainCategory,
} from "../enums.ts";
import type { ChoiceGroupView } from "./IChoiceGroup.ts";

export interface IIngredient {
  supplierGoodId: Types.ObjectId;
  measurementUnit: string; // convert.Unit
  requiredQuantity: number;
  costOfRequiredQuantity?: number;
  // Enriched at runtime by `calculateIngredientsCostPriceAndAllergies`
  // (adds allergens from SupplierGood).
  allergens?: string[];
}

/** One stored photo on a business good (Cloudinary URL + stable id). */
export interface IBusinessGoodImage {
  _id: Types.ObjectId | string;
  url: string;
}

/** Client-facing image projection. */
export interface BusinessGoodImageView {
  id: string;
  url: string;
}

export interface IBusinessGood {
  _id?: Types.ObjectId | string;
  name: string;
  keyword: string;
  mainCategory: string;
  subCategory?: string;
  subcategoryId?: Types.ObjectId | string;
  taxCategory?: GoodsTaxCategory;
  onMenu: boolean;
  available: boolean;
  availability?: AvailabilityState;
  /** Business-local YYYY-MM-DD when Manually unavailable was marked; absent for legacy. */
  manualUnavailableWorkDay?: string;
  addOn?: boolean;
  sellingPrice: number;
  businessId: Types.ObjectId | string;
  ingredients?: IIngredient[];
  setMenuIds?: Types.ObjectId[] | string[];
  costPrice?: number;
  grossProfitMarginDesired?: number;
  suggestedSellingPrice?: number;
  description?: string;
  allergens?: string[];
  /** Preferred stored shape: up to three images with ids. */
  images?: IBusinessGoodImage[];
  /** Legacy URL-only list; hydrated into `images` on read. */
  imagesUrl?: string[];
  deliveryTime?: number;
  preparationTime?: number;
  /** Ordered assignment of active choice groups from this venue. */
  choiceGroupIds?: Array<Types.ObjectId | string>;
  deleted?: boolean;
  deletedAt?: Date;
  deletedBy?: Types.ObjectId;
}

export interface BusinessGoodSubcategoryRef {
  id: string;
  label: string;
  mainCategory: SellableMainCategory;
}

/** Manager-or-above JSON projection of a venue business good. */
export interface ManagerBusinessGoodView {
  id: string;
  name: string;
  keyword: string;
  description?: string;
  mainCategory: string;
  subcategory: BusinessGoodSubcategoryRef;
  /** Absent on pre-3.1 documents that never received a tax category. */
  taxCategory?: GoodsTaxCategory;
  sellingPrice: number;
  /** Absent when neither preparationTime nor legacy deliveryTime was stored. */
  preparationTime?: number;
  onMenu: boolean;
  addOn: boolean;
  /** True when the good has neither recipe ingredients nor combo members. */
  simple: boolean;
  availability: AvailabilityState;
  /** Present while Manually unavailable and a work-day stamp exists. */
  manualUnavailableWorkDay?: string;
  images: BusinessGoodImageView[];
  /** Hydrated choice groups in assignment order; empty when none. */
  choiceGroups: ChoiceGroupView[];
  /** Present and true only for soft-deleted rows (manager includeDeleted reads). */
  deleted?: true;
}

/** Employee/supervisor on-menu JSON projection. */
export interface StaffBusinessGoodView {
  id: string;
  name: string;
  description?: string;
  mainCategory: string;
  subcategoryLabel: string;
  sellingPrice: number;
  /** Absent when neither preparationTime nor legacy deliveryTime was stored. */
  preparationTime?: number;
  addOn: boolean;
  /** True when the good has neither recipe ingredients nor combo members. */
  simple: boolean;
  availability: AvailabilityState;
  images: BusinessGoodImageView[];
  /** Hydrated choice groups in assignment order; empty when none. */
  choiceGroups: ChoiceGroupView[];
}
