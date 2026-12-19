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
import type { CustomerReceiptReviewInvite } from "restaurant-pos-packages/interfaces/ICustomerReceipt";
import { buildAppPageUrl } from "../config/appUrl.ts";

const REVIEW_INVITE_PATH = "review";

export function mintReviewInvite(): CustomerReceiptReviewInvite {
  const token = randomBytes(32).toString("hex");
  return {
    token,
    url: buildAppPageUrl(`${REVIEW_INVITE_PATH}/${encodeURIComponent(token)}`),
  };
}

export async function renderReviewQrDataUrl(url: string): Promise<string> {
  return QRCode.toDataURL(url, {
    errorCorrectionLevel: "M",
    margin: 1,
    width: 240,
  });
}
