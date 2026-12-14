import mongoose, { Schema, model } from "mongoose";
import * as enums from "restaurant-pos-packages/enums";
import { applyActiveOnlySoftDelete, softDeleteSchemaFields } from "./softDelete.ts";

const { fulfilmentStatusEnums } = enums;

/**
 * One fulfilment slice subdocument. A batch starts with exactly one slice at
 * `Sent`; the slice's status advances forward-only (row 3.4 later tickets) and
 * never lives on the order.
 */
const batchSliceSchema = new Schema(
  {
    fulfilmentStatus: {
      type: String,
      enum: [...fulfilmentStatusEnums],
      required: [true, "Fulfilment status is required!"],
    },
    setAt: {
      type: Date,
      default: undefined,
    },
  },
  { _id: false, trim: true },
);

const batchSchema = new Schema(
  {
    identificationCode: {
      type: String,
      required: [true, "Identification code is required!"],
    }, // server-issued kitchen/prep reference; unique per business (see index)
    businessId: {
      type: Schema.Types.ObjectId,
      ref: "Business",
      required: [true, "Business id is required!"],
      index: true,
    },
    salesInstanceId: {
      type: Schema.Types.ObjectId,
      ref: "SalesInstance",
      required: [true, "Sales instance id is required!"],
      index: true,
    },
    sentByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      index: true,
    },
    sentAsRole: {
      type: String,
      enum: ["employee", "customer"],
    },
    sentAt: { type: Date },
    slices: {
      type: [batchSliceSchema],
      default: undefined,
    },
    ...softDeleteSchemaFields,
  },
  {
    timestamps: true,
    trim: true,
  },
);

// The hard uniqueness guarantee: two batches in one business never share an
// identification code. The send service redraws on collision; this index is
// the backstop against a race.
batchSchema.index(
  { businessId: 1, identificationCode: 1 },
  { unique: true },
);

applyActiveOnlySoftDelete(batchSchema);

const Batch = mongoose.models.Batch || model("Batch", batchSchema);
export default Batch;
