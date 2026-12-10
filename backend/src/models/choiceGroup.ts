import mongoose, { Schema, model } from "mongoose";
import { applyActiveOnlySoftDelete, softDeleteSchemaFields } from "./softDelete.ts";

const choiceGroupSchema = new Schema(
  {
    businessId: {
      type: Schema.Types.ObjectId,
      ref: "Business",
      required: [true, "Business id is required!"],
      index: true,
    },
    name: { type: String, required: [true, "Name is required!"] },
    required: {
      type: Boolean,
      required: [true, "Required flag is required!"],
    },
    choices: {
      type: [
        {
          _id: false,
          label: { type: String, required: [true, "Choice label is required!"] },
        },
      ],
      validate: {
        validator(value: unknown) {
          return Array.isArray(value) && value.length > 0;
        },
        message: "At least one choice is required!",
      },
    },
    ...softDeleteSchemaFields,
  },
  {
    timestamps: true,
    trim: true,
  },
);

choiceGroupSchema.index(
  { businessId: 1, name: 1 },
  { unique: true, partialFilterExpression: { deleted: false } },
);

applyActiveOnlySoftDelete(choiceGroupSchema);

const ChoiceGroup =
  mongoose.models.ChoiceGroup || model("ChoiceGroup", choiceGroupSchema);
export default ChoiceGroup;
