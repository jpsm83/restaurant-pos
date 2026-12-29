import mongoose, { Schema, model } from "mongoose";
import { personalDetailsSchema } from "./personalDetails.ts";
import { applyActiveOnlySoftDelete, softDeleteSchemaFields } from "./softDelete.ts";
import * as enums from "restaurant-pos-packages/enums";

const { languagePreferenceEnums, themePreferenceEnums } = enums;

const notificationEntrySchema = new Schema(
  {
    notificationId: {
      type: Schema.Types.ObjectId,
      ref: "Notification",
      required: true,
    },
    readFlag: { type: Boolean, default: false },
    deletedFlag: { type: Boolean, default: false },
  }
);

const userSchema = new Schema(
  {
    // required fields
    personalDetails: {
      type: personalDetailsSchema,
      required: [true, "Personal details are required!"],
    }, // personal details of the user

    // optional fields
    /** UI language chosen by the person; unset until they choose one. */
    languagePreference: {
      type: String,
      enum: languagePreferenceEnums,
      default: undefined,
    },
    /** Appearance chosen by the person; unset until they choose one. */
    themePreference: {
      type: String,
      enum: themePreferenceEnums,
      default: undefined,
    },
    /** Google subject; server-owned and unique among active users. */
    googleId: { type: String, default: undefined },
    selfOrders: {
      type: [
        {
          type: Schema.Types.ObjectId,
          ref: "Order",
          index: true, // indexing references is a performance optimization, speed queries that frequently filter by this field
        },
      ],
      default: undefined,
    }, // self orders made by the user if you are logged as Client
    notifications: { type: [notificationEntrySchema], default: undefined }, // notifications received by the user

    /**
     * Sign-in email lifecycle (`personalDetails.email`): opaque tokens (hex) for confirm + reset flows.
     * `personalDetails.emailVerified` is the only verified flag.
     * Raw token values are emailed; stored until consumed or replaced.
     */
    verificationToken: { type: String, default: undefined },
    verificationTokenExpires: { type: Date, default: undefined },
    /** When the last verification link was sent; drives the per-account cooldown. */
    verificationRequestedAt: { type: Date, default: undefined },
    /** Fingerprint of the last consumed verification token; repeats read as done. */
    spentVerificationTokenHash: { type: String, default: undefined },
    resetPasswordToken: { type: String, default: undefined },
    resetPasswordExpires: { type: Date, default: undefined },
    /** When the last password-reset link was sent; drives the per-account cooldown. */
    resetPasswordRequestedAt: { type: Date, default: undefined },
    /** Fingerprint of the last consumed reset token; repeats read as done. */
    spentResetPasswordTokenHash: { type: String, default: undefined },
    /**
     * Pending sign-in email change (`personalDetails.email` stays active until
     * the new address confirms the emailed link). Server-owned and never read by
     * a client route or DTO.
     */
    pendingEmail: { type: String, default: undefined },
    pendingEmailToken: { type: String, default: undefined },
    pendingEmailExpires: { type: Date, default: undefined },
    /** When the last change link was sent; drives the per-account cooldown. */
    pendingEmailRequestedAt: { type: Date, default: undefined },
    /** Fingerprint of the last consumed email-change token; repeats read as done. */
    spentPendingEmailTokenHash: { type: String, default: undefined },
    /** Increment on password reset / password change to refuse refresh sessions from the previous generation. */
    refreshSessionVersion: { type: Number, default: 0 },
    /**
     * Composite privacy-notice and account-terms acknowledgement. New Users
     * accept at creation; legacy rows carry `false` and are not re-prompted.
     */
    privacyAccepted: { type: Boolean, default: false },
    /** Server-set time of the acceptance; never client-supplied. */
    privacyAcceptedAt: { type: Date, default: undefined },
    /** Marketing consent is off by default and is not client-editable here. */
    marketingConsent: { type: Boolean, default: false },
    /** When marketing consent was last granted or withdrawn; unset until then. */
    marketingConsentUpdatedAt: { type: Date, default: undefined },
    ...softDeleteSchemaFields,
  },
  {
    timestamps: true,
    trim: true,
  },
);

// Supports inbox lookup and joins from User.notifications to Notification.
userSchema.index({ "notifications.notificationId": 1 });

userSchema.index({ verificationToken: 1 }, { sparse: true });
userSchema.index({ resetPasswordToken: 1 }, { sparse: true });
userSchema.index({ pendingEmailToken: 1 }, { sparse: true });
userSchema.index({ spentVerificationTokenHash: 1 }, { sparse: true });
userSchema.index({ spentResetPasswordTokenHash: 1 }, { sparse: true });
userSchema.index({ spentPendingEmailTokenHash: 1 }, { sparse: true });
// A Google subject belongs to one active User; a soft-deleted row may release it.
userSchema.index(
  { googleId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      googleId: { $type: "string" },
      deleted: false,
    },
  },
);
// Sign-in email is unique among active users. A soft-deleted row must not hold the address.
userSchema.index(
  { "personalDetails.email": 1 },
  { unique: true, partialFilterExpression: { deleted: false } },
);

applyActiveOnlySoftDelete(userSchema);

const User = mongoose.models.User || model("User", userSchema);
export default User;
