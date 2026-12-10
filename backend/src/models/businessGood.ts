import mongoose, { Schema, model } from "mongoose";
import * as enums from "restaurant-pos-packages/enums";
import { applyActiveOnlySoftDelete, softDeleteSchemaFields } from "./softDelete.ts";

const {
  mainCategoriesEnums,
  measurementUnitEnums,
  allergensEnums,
  goodsTaxCategoriesEnums,
  availabilityStateEnums,
} = enums;

const businessGoodSchema = new Schema(
  {
    // required fields
    name: { type: String, required: [true, "Name is required!"] }, // name of the business good
    keyword: { type: String, required: [true, "Keyword is required!"] }, // keyword for search "burger", "sides", "beer"
    mainCategory: {
      type: String,
      enum: mainCategoriesEnums,
      required: [true, "Main category is required!"],
    }, // principal category of the business good
    subCategory: {
      type: String,
    }, // legacy free-text subcategory; new goods use subcategoryId
    subcategoryId: {
      type: Schema.Types.ObjectId,
      ref: "Subcategory",
      index: true,
    },
    taxCategory: {
      type: String,
      enum: [...goodsTaxCategoriesEnums],
    },
    onMenu: { type: Boolean, default: true }, // if the business good is on the menu right now
    available: { type: Boolean, default: true }, // legacy boolean; new goods use availability
    availability: {
      type: String,
      enum: [...availabilityStateEnums],
    },
    /** Business-local work day (YYYY-MM-DD) stamped when marking Manually unavailable. */
    manualUnavailableWorkDay: { type: String },
    addOn: { type: Boolean, default: false },
    sellingPrice: {
      type: Number,
      required: [true, "Selling price is required!"],
    }, // price for customers
    businessId: {
      type: Schema.Types.ObjectId,
      ref: "Business",
      required: [true, "Business id is required!"],
      index: true, // indexing references is a performance optimization, speed queries that frequently filter by this field
    },

    // BUSINESSGOOD CAN HAVE A INGREDIENTS ARRAY OR SETMENU ARRAY
    // IT CANNOT BE BOTH
    // AND IT CAN BE NONE
    // ingredients is an array of objects that contains the supplierGood and the quantity needed to build a businessGood
    ingredients: {
      type: [
        {
          supplierGoodId: {
            type: Schema.Types.ObjectId,
            ref: "SupplierGood",
            required: [true, "Supplier good id is required!"],
            index: true, // indexing references is a performance optimization, speed queries that frequently filter by this field
          }, // Supplier good used as an ingredient - e.g., ground meat (id)
          measurementUnit: {
            type: String,
            enum: measurementUnitEnums,
            required: [true, "Measurement unit is required!"],
          }, // Unit used for measurement - e.g., (grams) of ground meat - REQUIRED FOR ANALYTICS
          requiredQuantity: {
            type: Number,
            required: [true, "Required quantity is required!"],
          }, // Quantity needed to prepare the business good - e.g., (250) grams of ground meat
          costOfRequiredQuantity: { type: Number }, // Cost price of the required quantity to prepare the business good
          // Before the calculation, make sure the ingredient.measurementUnit is the same as the measurementUnit
          // If not, convert the measurementUnit to the ingredient.measurementUnit
          // Then calculate the cost price of the required quantity
          // This calculation is done in the frontend and saved here
        },
      ],
      default: undefined,
    },
    // set menu is a group of business goods that are sold together in a single cheaper price
    setMenuIds: {
      type: [
        {
          type: Schema.Types.ObjectId,
          ref: "BusinessGood",
          index: true, // indexing references is a performance optimization, speed queries that frequently filter by this field
        },
      ],
      default: undefined,
    }, // all business goods that are part of the set menu
    // optional fields
    costPrice: { type: Number }, // sun of all ingredients.costOfRequiredQuantity
    grossProfitMarginDesired: { type: Number }, // desired gross profit margin - should show employee a list of most used gross profit margins depending of the dish
    suggestedSellingPrice: { type: Number }, // costPrice * (1 + grossProfitMarginDesired / 100)
    description: { type: String }, // description of the business good
    allergens: { type: [String], enum: allergensEnums , default: undefined }, // allergens of the business good - have to follow the allergens from the supplier goods and add more if needed
    images: {
      type: [
        {
          _id: { type: Schema.Types.ObjectId, required: true },
          url: { type: String, required: true },
        },
      ],
      default: undefined,
    },
    imagesUrl: { type: [String] }, // legacy URL-only list; new goods use images
    deliveryTime: { type: Number }, // legacy prep/delivery minutes; new goods use preparationTime
    preparationTime: { type: Number },
    /** Ordered assignment of venue choice groups; empty means none. */
    choiceGroupIds: {
      type: [
        {
          type: Schema.Types.ObjectId,
          ref: "ChoiceGroup",
        },
      ],
      default: undefined,
    },
    ...softDeleteSchemaFields,
  },
  {
    timestamps: true,
    trim: true,
  }
);

businessGoodSchema.index(
  { businessId: 1, name: 1 },
  { unique: true, partialFilterExpression: { deleted: false } },
);

applyActiveOnlySoftDelete(businessGoodSchema);

const BusinessGood =
  mongoose.models.BusinessGood ||
  model("BusinessGood", businessGoodSchema);
export default BusinessGood;
