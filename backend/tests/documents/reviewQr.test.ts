/**
 * Review invite QR helpers: opaque token minting, reserved review URL from
 * the trusted app base URL, deterministic server-side QR rendering, and a
 * clear failure when no base URL is configured.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildReviewInviteUrl,
  mintReviewInviteToken,
  renderReviewQrDataUrl,
} from "../../src/documents/reviewQr.ts";

describe("reviewQr", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("mints unique opaque 64-hex tokens", () => {
    const first = mintReviewInviteToken();
    const second = mintReviewInviteToken();
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(second).toMatch(/^[a-f0-9]{64}$/);
    expect(second).not.toBe(first);
  });

  it("builds the absolute reserved review URL from the trusted app base URL", () => {
    vi.stubEnv("APP_BASE_URL", "https://app.example.com");
    const token = "a".repeat(64);
    expect(buildReviewInviteUrl(token)).toBe(
      `https://app.example.com/review/${token}`,
    );
  });

  it("respects a path prefix on the app base URL", () => {
    vi.stubEnv("APP_BASE_URL", "https://app.example.com/my-app/");
    expect(buildReviewInviteUrl("abc")).toBe(
      "https://app.example.com/my-app/review/abc",
    );
  });

  it("renders the QR deterministically server-side from the URL", async () => {
    const url = `https://app.example.com/review/${"b".repeat(64)}`;
    const first = await renderReviewQrDataUrl(url);
    const second = await renderReviewQrDataUrl(url);
    expect(first).toBe(second);
    expect(first).toMatch(/^data:image\/png;base64,/);
  });

  it("fails clearly when no trusted app base URL is configured", () => {
    vi.stubEnv("APP_BASE_URL", "");
    vi.stubEnv("PUBLIC_APP_URL", "");
    vi.stubEnv("FRONTEND_URL", "");
    expect(() => buildReviewInviteUrl("abc")).toThrow(
      "no trusted app base URL",
    );
  });

  it("rejects an empty token", () => {
    vi.stubEnv("APP_BASE_URL", "https://app.example.com");
    expect(() => buildReviewInviteUrl("   ")).toThrow("Token is required");
  });
});
