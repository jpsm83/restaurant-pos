/**
 * Persisted sales-instance record shape.
 *
 * `ISalesInstance` is the shared caller-visible shape; the server-only payment
 * attempt identity, request fingerprint, and customer receipt email live here
 * and are hidden from generic sitting reads.
 */
import type { ISalesInstance } from "restaurant-pos-packages/interfaces/ISalesInstance";

declare const paymentAttemptIdentityBrand: unique symbol;

/** Server-side attempt identity for a customer self-order/delivery pay sitting. */
export type PaymentAttemptIdentity = string & {
  readonly [paymentAttemptIdentityBrand]: true;
};

declare const paymentAttemptFingerprintBrand: unique symbol;

/** Request fingerprint bound to a sitting's payment attempt identity. */
export type PaymentAttemptFingerprint = string & {
  readonly [paymentAttemptFingerprintBrand]: true;
};

/** Server-only sitting fields kept out of the shared public shape and reads. */
export interface StoredSalesInstance extends ISalesInstance {
  paymentId?: PaymentAttemptIdentity;
  paymentAttemptFingerprint?: PaymentAttemptFingerprint;
  /**
   * Optional staff-captured customer receipt email. Server-owned, normalized,
   * and hidden from generic reads and customer projections.
   */
  customerReceiptEmail?: string;
}
