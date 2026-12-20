import mongoose, { Schema, model } from "mongoose";
import { documentKindEnums } from "restaurant-pos-packages/enums";
import type { CustomerDocumentStatus } from "restaurant-pos-packages/interfaces/ICustomerDocument";

/**
 * Immutable issued customer bill/receipt snapshot.
 *
 * Stores the frozen required-content body under its platform-issued number.
 * Only one active version exists per (salesInstance, kind); superseded
 * versions stay on file for replacement after reopened-day amendments.
 */
export const customerDocumentStatusEnums = [
  "active",
  "superseded",
] as const satisfies readonly CustomerDocumentStatus[];
export type { CustomerDocumentStatus };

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
    /**
     * Active User matched server-side from the captured receipt email, if any.
     * Hidden from document reads and API responses by default.
     */
    linkedUserId: { type: Schema.Types.ObjectId, ref: "User", select: false },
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
// Only receipts carry body.reviewQr.token; bills omit it from the sparse index.
customerDocumentSchema.index(
  { "body.reviewQr.token": 1 },
  { unique: true, sparse: true },
);

const CustomerDocument =
  mongoose.models.CustomerDocument ||
  model("CustomerDocument", customerDocumentSchema);
export default CustomerDocument;
