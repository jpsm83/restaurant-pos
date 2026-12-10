import mongoose, { Schema, model } from "mongoose";
import { sellableMainCategoriesEnums } from "restaurant-pos-packages/enums";
import { applyActiveOnlySoftDelete, softDeleteSchemaFields } from "./softDelete.ts";

const subcategorySchema = new Schema(
  {
    businessId: {
      type: Schema.Types.ObjectId,
      ref: "Business",
      required: [true, "Business id is required!"],
      index: true,
    },
    mainCategory: {
      type: String,
      enum: [...sellableMainCategoriesEnums],
      required: [true, "Main category is required!"],
    },
    label: { type: String, required: [true, "Label is required!"] },
    parentId: {
      type: Schema.Types.ObjectId,
      ref: "Subcategory",
      default: null,
      index: true,
    },
    seeded: { type: Boolean, default: false },
    ...softDeleteSchemaFields,
  },
  {
    timestamps: true,
    trim: true,
  },
);

subcategorySchema.index(
  { businessId: 1, mainCategory: 1, parentId: 1, label: 1 },
  { unique: true, partialFilterExpression: { deleted: false } },
);

applyActiveOnlySoftDelete(subcategorySchema);

const Subcategory =
  mongoose.models.Subcategory || model("Subcategory", subcategorySchema);
export default Subcategory;
