import { createHash } from "node:crypto";

/**
 * Server-side attempt identity for a self-order or delivery pay sitting.
 *
 * Derived from the shared rail's scope (caller, method, route, accepted key):
 * the sitting's unique index spans active and deleted rows, so binding to the
 * full scope keeps a key reused on another route or by another caller from
 * resolving to someone else's sitting.
 */
export function paymentAttemptIdentity(scope: {
  callerId: string;
  method: string;
  route: string;
  idempotencyKey: string;
}): string {
  return createHash("sha256")
    .update(
      `${scope.callerId}:${scope.method.toUpperCase()}:${scope.route}:${scope.idempotencyKey}`,
    )
    .digest("hex");
}
