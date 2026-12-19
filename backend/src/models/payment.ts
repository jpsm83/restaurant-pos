import mongoose, { Schema, model } from "mongoose";
import * as enums from "restaurant-pos-packages/enums";
import { applyActiveOnlySoftDelete, softDeleteSchemaFields } from "./softDelete.ts";

const {
  creditCardEnums,
  paymentStatusEnums,
  paymentTakenByCapacityEnums,
  recordablePaymentMethodTypesEnums,
} = enums;

/**
 * A recorded settlement entry against a bill. In stage 1 every payment reads
 * as settled immediately: no pending/failed state and no provider reference.
 */
const paymentSchema = new Schema(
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
    paymentMethodType: {
      type: String,
      enum: [...recordablePaymentMethodTypesEnums],
      required: [true, "Payment method type is required!"],
    },
    methodBranch: {
      type: String,
      enum: ["Cash", ...creditCardEnums],
      required: [true, "Method branch is required!"],
    },
    amount: {
      type: Number,
      required: [true, "Payment amount is required!"],
      min: [0, "Payment amount cannot be negative!"],
    },
    // Recorded tip taken on a digital payment, stored separately from the
    // amount so it never settles the bill. Cash payments never carry one.
    tipAmount: {
      type: Number,
      required: false,
      default: 0,
      min: [0, "Tip amount cannot be negative!"],
    },
    // Tip-category tax drawn out of tipAmount, recorded as a snapshot when
    // the payment is taken. Cash payments carry no tip, so this reads 0.
    tipTaxAmount: {
      type: Number,
      required: false,
      default: 0,
      min: [0, "Tip tax amount cannot be negative!"],
    },
    // Resolved tender outcome persisted at settlement so receipts can be
    // reconstructed deterministically. Existing rows without these fields
    // read as tendered = amount + tip, change = 0, kept = 0.
    tenderedAmount: {
      type: Number,
      required: false,
      min: [0, "Tendered amount cannot be negative!"],
    },
    changeAmount: {
      type: Number,
      required: false,
      min: [0, "Change amount cannot be negative!"],
    },
    keptAmount: {
      type: Number,
      required: false,
      min: [0, "Kept amount cannot be negative!"],
    },
    takenByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: [true, "Taken by user id is required!"],
      index: true,
    },
    takenByCapacity: {
      type: String,
      enum: [...paymentTakenByCapacityEnums],
      required: [true, "Taken by capacity is required!"],
      default: "employee",
    },
    takenAt: {
      type: Date,
      required: [true, "Taken at is required!"],
    },
    status: {
      type: String,
      enum: [...paymentStatusEnums],
      required: [true, "Payment status is required!"],
      default: "settled",
    },
    ...softDeleteSchemaFields,
  },
  {
    timestamps: true,
    trim: true,
  },
);

applyActiveOnlySoftDelete(paymentSchema);

const Payment = mongoose.models.Payment || model("Payment", paymentSchema);
export default Payment;
