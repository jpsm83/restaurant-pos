import mongoose, { Schema, model } from "mongoose";
import { documentKindEnums } from "restaurant-pos-packages/enums";

/**
 * Immutable issued customer bill/receipt snapshot.
 *
 * Stores the frozen required-content body under its platform-issued number.
 * Only one active version exists per (salesInstance, kind); superseded
 * versions stay on file for replacement after reopened-day amendments.
 */
export const customerDocumentStatusEnums = ["active", "superseded"] as const;
export type CustomerDocumentStatus =
  (typeof customerDocumentStatusEnums)[number];

const customerDocumentSchema = new Schema(
  {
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
    kind: {
      type: String,
      enum: [...documentKindEnums],
      required: [true, "Document kind is required!"],
    },
    number: {
      type: Number,
      min: [1, "Document number must be positive!"],
      required: [true, "Document number is required!"],
    },
    status: {
      type: String,
      enum: [...customerDocumentStatusEnums],
      default: "active",
      required: true,
    },
    issuedAt: {
      type: Date,
      required: [true, "Issued at is required!"],
    },
    workDay: { type: String },
    timezone: { type: String },
    dailyReferenceNumber: { type: Number },
    supersedesNumber: { type: Number, min: 1 },
    supersededByNumber: { type: Number, min: 1 },
    /** Receipt-only opaque review-invite token and absolute invitation URL. */
    reviewInviteToken: { type: String },
    reviewInviteUrl: { type: String },
    body: {
      type: Schema.Types.Mixed,
      required: [true, "Document body is required!"],
    },
  },
  {
    timestamps: true,
  },
);

customerDocumentSchema.index(
  { businessId: 1, kind: 1, number: 1 },
  { unique: true },
);
customerDocumentSchema.index(
  { salesInstanceId: 1, kind: 1 },
  {
    unique: true,
    partialFilterExpression: { status: "active" },
  },
);
customerDocumentSchema.index(
  { reviewInviteToken: 1 },
  { unique: true, sparse: true },
);

const CustomerDocument =
  mongoose.models.CustomerDocument ||
  model("CustomerDocument", customerDocumentSchema);
export default CustomerDocument;
