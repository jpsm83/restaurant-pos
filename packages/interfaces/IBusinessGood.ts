import type { Types } from "mongoose";
import type {
  AvailabilityState,
  GoodsTaxCategory,
  SellableMainCategory,
} from "../enums.ts";

export interface IIngredient {
  supplierGoodId: Types.ObjectId;
  measurementUnit: string; // convert.Unit
  requiredQuantity: number;
  costOfRequiredQuantity?: number;
  // Enriched at runtime by `calculateIngredientsCostPriceAndAllergies`
  // (adds allergens from SupplierGood).
  allergens?: string[];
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
  imagesUrl?: string[];
  deliveryTime?: number;
  preparationTime?: number;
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
  availability: AvailabilityState;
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
  availability: AvailabilityState;
}
