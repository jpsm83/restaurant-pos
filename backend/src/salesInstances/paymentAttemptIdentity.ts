import { createHash } from "node:crypto";
import type {
  PaymentAttemptFingerprint,
  PaymentAttemptIdentity,
} from "./salesInstanceRecord.ts";

/**
 * Server-side attempt identity for a self-order or delivery pay sitting.
 *
 * Derived from the shared rail's scope plus the concrete business and request
 * path: the sitting's unique index spans active, deleted, cross-business and
 * cross-location rows, so binding to that full scope keeps a key reused
 * elsewhere from resolving to someone else's sitting.
 */
export function paymentAttemptIdentity(scope: {
  caller: string;
  method: string;
  route: string;
  requestPath: string;
  businessId: string;
  idempotencyKey: string;
}): PaymentAttemptIdentity {
  return createHash("sha256")
    .update(
      `${scope.caller}:${scope.method.toUpperCase()}:${scope.route}:${scope.requestPath}:${scope.businessId}:${scope.idempotencyKey}`,
    )
    .digest("hex") as PaymentAttemptIdentity;
}

/** Bind the shared request fingerprint to the customer-pay sitting field. */
export function toPaymentAttemptFingerprint(
  rawFingerprint: string,
): PaymentAttemptFingerprint {
  return rawFingerprint as PaymentAttemptFingerprint;
}
