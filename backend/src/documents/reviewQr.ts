/**
 * Meal-receipt review QR block.
 *
 * Each receipt snapshot mints an opaque review-invite token and stores its
 * absolute `/review/<token>` invitation URL built from the trusted app base
 * URL. The QR is rendered deterministically server-side from that stored URL
 * so reprints keep the same token, URL, and QR. The review flow itself lands
 * in Phase 8.4; this phase only freezes and renders the invite block.
 */
import { randomBytes } from "node:crypto";
import QRCode from "qrcode";
import { resolveAppBaseUrl } from "../auth/emailLinks.ts";

export const REVIEW_INVITE_PATH = "review";

/** Mint a unique opaque review-invite token for one receipt snapshot. */
export function mintReviewInviteToken(): string {
  return randomBytes(32).toString("hex");
}

/** Build the absolute invitation URL under the reserved review path. */
export function buildReviewInviteUrl(rawToken: string): string {
  const token = rawToken.trim();
  if (!token) {
    throw new Error("Token is required");
  }

  let base: string;
  try {
    base = resolveAppBaseUrl();
  } catch {
    throw new Error(
      "Review QR: no trusted app base URL. Set APP_BASE_URL (or PUBLIC_APP_URL, FRONTEND_URL).",
    );
  }

  const baseForResolve = base.endsWith("/") ? base : `${base}/`;
  return new URL(
    `${REVIEW_INVITE_PATH}/${encodeURIComponent(token)}`,
    baseForResolve,
  ).href;
}

/** Deterministically render the stored invitation URL as a QR image. */
export async function renderReviewQrDataUrl(url: string): Promise<string> {
  const trimmed = url.trim();
  if (!trimmed) {
    throw new Error("Review QR URL is required");
  }
  return QRCode.toDataURL(trimmed, {
    errorCorrectionLevel: "M",
    margin: 1,
    width: 240,
  });
}
