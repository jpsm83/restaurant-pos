import mongoose, { Schema, model } from "mongoose";
import * as enums from "restaurant-pos-packages/enums";
import type { ISalesInstance } from "restaurant-pos-packages/interfaces/ISalesInstance";
import { applyActiveOnlySoftDelete, softDeleteSchemaFields } from "./softDelete.ts";

/** Server-only sitting fields kept out of the shared public shape and reads. */
export interface StoredSalesInstance extends ISalesInstance {
  paymentId?: string;
  paymentAttemptFingerprint?: string;
}

const { salesInstanceStatusEnums } = enums;


const salesInstanceSchema = new Schema(
  {
    // required fields
    dailyReferenceNumber: {
      type: Number,
      required: [true, "Daily reference number is required!"],
    }, // reference number for the day, every object create in the same day will have the same reference number
    salesPointId: {
      type: Schema.Types.ObjectId,
      ref: "SalesPoint",
      required: [true, "Sales point id is required!"],
      index: true, // indexing references is a performance optimization, speed queries that frequently filter by this field
    }, // reference with the business sales instance
    guests: { type: Number, required: [true, "Guest is required!"] }, // number of guests in the table - REQUIRED FOR ANALYTICS
    salesInstanceStatus: {
      type: String,
      enum: salesInstanceStatusEnums,
      default: "Occupied",
    }, // status of the table
    openedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      index: true, // indexing references is a performance optimization, speed queries that frequently filter by this field
    }, // user that opened the table (employee or customer by openedAsRole)
    openedAsRole: {
      type: String,
      enum: ["employee", "customer"],
    }, // whether opened as employee or customer
    responsibleByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      index: true, // indexing references is a performance optimization, speed queries that frequently filter by this field
    }, // user (employee) that is responsible for the table - one can open, finish the shift then pass the responsability to another - does not apply for self ordering
    closedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
    }, // user (employee) that closed the table, same as responsibleBy - does not apply for self ordering
    businessId: {
      type: Schema.Types.ObjectId,
      ref: "Business",
      required: [true, "Business id is required!"],
      index: true, // indexing references is a performance optimization, speed queries that frequently filter by this field
    }, // business where the table is located
    /**
     * Server-side attempt identity for customer self-order/delivery payment
     * acceptance, derived from the accepted `Idempotency-Key`. Unique across
     * active and soft-deleted sittings: a retry must resolve to the sitting
     * that already holds it, so this index is not active-only. Hidden from
     * generic sitting reads.
     */
    paymentId: {
      type: String,
      index: true,
      unique: true,
      sparse: true, // allow documents without paymentId
      select: false,
    },
    /**
     * Fingerprint of the request that produced the attempt identity, so a key
     * reused with a different payload still conflicts after the rail expires.
     * Hidden from generic sitting reads.
     */
    paymentAttemptFingerprint: { type: String, select: false },
    reservationId: {
      type: Schema.Types.ObjectId,
      ref: "Reservation",
      index: true,
    }, // optional link to reservation that originated this sales instance (set on first order)

    // non required fields
    clientName: { type: String }, // name of the client that is in the table
    closedAt: { type: Date }, // date and time when the table was closed
    edited: { type: Boolean, default: false }, // bill changed after the work day was closed and reopened
    /** Active lifelong per-Business bill number; assigned on first Bill request. */
    billNumber: { type: Number, min: 1 },
    /** When the bill number was first issued. */
    billRequestedAt: { type: Date },
    /** Active lifelong per-Business receipt number; issued at full settlement. */
    receiptNumber: { type: Number, min: 1 },
    /** When the receipt was issued at full settlement. */
    receiptIssuedAt: { type: Date },
    /**
     * Optional staff-captured customer receipt email. Server-owned and hidden
     * from generic reads and customer projections; the capture endpoint is the
     * only client path that sets it.
     */
    customerReceiptEmail: { type: String, select: false },
    ...softDeleteSchemaFields,
  },
  {
    timestamps: true,
    trim: true,
  }
);

applyActiveOnlySoftDelete(salesInstanceSchema);

const SalesInstance =
  mongoose.models.SalesInstance || model("SalesInstance", salesInstanceSchema);
export default SalesInstance;
