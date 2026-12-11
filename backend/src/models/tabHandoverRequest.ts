import mongoose, { Schema, model } from "mongoose";
import * as enums from "restaurant-pos-packages/enums";

const { tabHandoverRequestStatusEnums } = enums;

// A handover request is status-transitioned (pending → accepted | declined |
// cancelled), never soft-deleted: a decided request is retained as history, not
// discarded, so it carries no soft-delete rail.
const tabHandoverRequestSchema = new Schema(
  {
    salesInstanceId: {
      type: Schema.Types.ObjectId,
      ref: "SalesInstance",
      required: [true, "SalesInstance id is required!"],
      index: true,
    },
    businessId: {
      type: Schema.Types.ObjectId,
      ref: "Business",
      required: [true, "Business id is required!"],
      index: true,
    },
    requesterUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: [true, "Requester user id is required!"],
      index: true,
    },
    responsibleByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: [true, "Responsible user id is required!"],
      index: true,
    },
    status: {
      type: String,
      enum: tabHandoverRequestStatusEnums,
      default: "pending",
      index: true,
    },
  },
  {
    timestamps: true,
    trim: true,
  }
);

// At most one pending request per open staff tab. Once a request is decided or
// cancelled its status leaves `pending`, freeing the index slot for a later
// request. The route also checks this for a clean 409 before relying on the
// unique index as the concurrency safety net. The explicit name keeps the
// partial index distinct from the field's plain `salesInstanceId` index.
tabHandoverRequestSchema.index(
  { salesInstanceId: 1 },
  {
    name: "salesInstanceId_pending_unique",
    unique: true,
    partialFilterExpression: { status: "pending" },
  },
);

const TabHandoverRequest =
  mongoose.models.TabHandoverRequest ||
  model("TabHandoverRequest", tabHandoverRequestSchema);
export default TabHandoverRequest;
