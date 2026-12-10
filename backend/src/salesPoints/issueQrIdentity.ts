/**
 * Issue an opaque, unguessable QR identity for a sales point.
 *
 * The identity is server-owned: clients never supply it. Image rendering and
 * Cloudinary upload stay out of this helper — the stored value is the
 * identity string itself.
 */
import { randomBytes } from "node:crypto";

/** 32 random bytes as hex — opaque and unguessable. */
export function issueQrIdentity(): string {
  return randomBytes(32).toString("hex");
}
