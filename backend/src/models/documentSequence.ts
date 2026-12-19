import mongoose, { Schema, model } from "mongoose";
import { documentKindEnums } from "restaurant-pos-packages/enums";

/**
 * Lifelong per-Business per-kind document number sequence.
 *
 * One row per (Business, kind) holds the last issued positive integer. The
 * increment runs inside the issuing transaction so a rollback consumes no
 * number; the unique key is the concurrency backstop.
 */
const documentSequenceSchema = new Schema(
  {
    businessId: {
      type: Schema.Types.ObjectId,
      ref: "Business",
      required: [true, "Business id is required!"],
    },
    kind: {
      type: String,
      enum: documentKindEnums,
      required: [true, "Document kind is required!"],
    },
    lastNumber: {
      type: Number,
      min: [0, "Last number cannot be negative!"],
      default: 0,
      required: true,
    },
  },
  {
    timestamps: true,
  },
);

documentSequenceSchema.index(
  { businessId: 1, kind: 1 },
  { unique: true },
);

const DocumentSequence =
  mongoose.models.DocumentSequence ||
  model("DocumentSequence", documentSequenceSchema);
export default DocumentSequence;
