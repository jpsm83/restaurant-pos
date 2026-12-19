import { buildAppPageUrl } from "../config/appUrl.ts";

export const AUTH_EMAIL_PATH_CONFIRM_EMAIL = "confirm-email";
export const AUTH_EMAIL_PATH_CONFIRM_EMAIL_CHANGE = "confirm-email-change";
export const AUTH_EMAIL_PATH_RESET_PASSWORD = "reset-password";
export const AUTH_EMAIL_PATH_SIGN_IN = "login";
export const AUTH_EMAIL_PATH_FORGOT_PASSWORD = "forgot-password";

function buildAuthPageLink(pathSegment: string, rawToken: string): string {
  const token = rawToken.trim();
  if (!token) {
    throw new Error("Token is required");
  }

  const query = new URLSearchParams({ token }).toString();
  return buildAppPageUrl(`${pathSegment}?${query}`);
}

export function buildConfirmEmailLink(rawToken: string): string {
  return buildAuthPageLink(AUTH_EMAIL_PATH_CONFIRM_EMAIL, rawToken);
}

export function buildConfirmEmailChangeLink(rawToken: string): string {
  return buildAuthPageLink(AUTH_EMAIL_PATH_CONFIRM_EMAIL_CHANGE, rawToken);
}

export function buildResetPasswordLink(rawToken: string): string {
  return buildAuthPageLink(AUTH_EMAIL_PATH_RESET_PASSWORD, rawToken);
}

export function buildSignInLink(): string {
  return buildAppPageUrl(AUTH_EMAIL_PATH_SIGN_IN);
}

export function buildForgotPasswordLink(): string {
  return buildAppPageUrl(AUTH_EMAIL_PATH_FORGOT_PASSWORD);
}
