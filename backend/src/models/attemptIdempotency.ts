/**
 * Stored `/api/v1` attempt-idempotency outcome (ADR-0020).
 *
 * Rows are scoped to caller + method + route + key, hold the request payload
 * fingerprint while in flight, then the completed response for 24 hours.
 */
import mongoose, { Schema, model } from "mongoose";

const ATTEMPT_STATES = ["pending", "completed"] as const;

const attemptIdempotencySchema = new Schema({
  caller: { type: String, required: true },
  method: { type: String, required: true },
  route: { type: String, required: true },
  key: { type: String, required: true },
  fingerprint: { type: String, required: true },
  state: {
    type: String,
    enum: ATTEMPT_STATES,
    default: "pending",
    required: true,
  },
  responseStatus: { type: Number },
  responseBody: { type: String },
  responseContentType: { type: String },
  /** Cookie mutations from the original reply, replayed so sessions survive. */
  responseSetCookies: { type: [String], default: undefined },
  /** Pending attempts may be reclaimed after this short lease expires. */
  leaseExpiresAt: { type: Date },
  /** Fencing token held by the current pending lease owner. */
  leaseId: { type: String },
  expiresAt: { type: Date, required: true },
});

attemptIdempotencySchema.index(
  { caller: 1, method: 1, route: 1, key: 1 },
  { unique: true },
);
attemptIdempotencySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const AttemptIdempotency =
  mongoose.models.AttemptIdempotency ||
  model("AttemptIdempotency", attemptIdempotencySchema);

export default AttemptIdempotency;
