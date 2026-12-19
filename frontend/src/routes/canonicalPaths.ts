/**
 * Canonical URLs & path matching for the app shell (`src/routes` — see `AuthRouteGuards.tsx`).
 *
 * ## Role
 * Pure functions only (no React). Every programmatic navigation or link that must stay in sync
 * with the route tree should derive paths from here so strings are not duplicated in pages.
 *
 * ## Self-service routes are session-derived
 * The signed-in User is request context, so `/dashboard`, `/account/*`, `/favorites`, `/mode`, and
 * the retired `/employee/*` compatibility URLs carry no user id. An id appears in a URL only when
 * the URL addresses that resource: `/business/:businessId` is a venue the person may switch
 * between. See ADR-0013. The retired `/profile` URL redirects to `/account/profile` rather than
 * carrying identity. The account area is the single global User surface: its destinations open
 * from either Customer or Business mode without changing the stored mode (ADR-0018).
 *
 * ## Who imports this
 * - `auth/postLoginRedirect.ts` — first URL after login / signup (`getPostLoginDestination`).
 * - `appRoutes.tsx` — route declarations and legacy `/:userId/...` redirect targets.
 * - `context/AuthModeContext.tsx` — `isModeScopedPath` enables the stored-mode query.
 * - `components/AccountMenuPopover.tsx` — the Account entry point.
 * - `layouts/CustomerLayout.tsx`, `layouts/CustomerAccountLayout.tsx` (the global account
 *   sidebar), `layouts/BusinessLayout.tsx`.
 * - `pages/SelectUserModePage.tsx` — Customer dashboard or the first enterable venue after selection.
 * - `routes/EmployeeRedirects.tsx` — retired employee URLs.
 *
 * ## How it wires to the router
 * `appRoutes.tsx` declares concrete `<Route path="…">` segments (`dashboard`, `account/profile`,
 * `account/address`, `account/security`, `favorites`, `settings/profile`, …). Those paths must match what the
 * `canonical*` helpers build. If you add a new shell segment, add a helper here and use it in
 * guards + post-login + any feature navigation. Legacy `/:userId/...` URLs redirect in
 * `appRoutes.tsx`.
 *
 * ## Flow (typical)
 * 1. User signs in → `getPostLoginDestination` returns the Customer dashboard.
 * 2. Self-service routes render for the session without a path id.
 * 3. Venue data pages build `/business/:businessId/*` links from the route param, not the session.
 */

/** MongoDB ObjectId as 24 hex chars (case-insensitive). */
const MONGO_OBJECT_ID_HEX = /^[a-fA-F0-9]{24}$/;

export function isLikelyMongoObjectIdString(value: string | undefined): boolean {
  return Boolean(value && MONGO_OBJECT_ID_HEX.test(value));
}

/** Venue base: `/business/:businessId` (child routes: `dashboard`, `settings/profile`, …). */
export function canonicalBusinessDashboardPath(businessId: string): string {
  return `/business/${businessId}`;
}

/** The venue id addressed by a `/business/:businessId/*` pathname, if any. */
export function businessIdFromPathname(pathname: string): string | undefined {
  const match = /^\/business\/([^/]+)/.exec(pathname);
  return match?.[1];
}

export function canonicalBusinessDashboardRoutePath(businessId: string): string {
  return `${canonicalBusinessDashboardPath(businessId)}/dashboard`;
}

export function canonicalBusinessProfilePath(businessId: string): string {
  return `${canonicalBusinessDashboardPath(businessId)}/settings/profile`;
}

/** The active venue's Company page (owner-only in the Business shell). */
export function canonicalBusinessCompanyPath(businessId: string): string {
  return `${canonicalBusinessDashboardPath(businessId)}/company`;
}

/** The active venue's People page (manager/admin-only in the Business shell). */
export function canonicalBusinessPeoplePath(businessId: string): string {
  return `${canonicalBusinessDashboardPath(businessId)}/people`;
}

/** The active venue's Menu page (manager/admin-only in the Business shell). */
export function canonicalBusinessMenuPath(businessId: string): string {
  return `${canonicalBusinessDashboardPath(businessId)}/menu`;
}

/** Manage → Service setup → Sales points (manager/admin/Owner authoring). */
export function canonicalBusinessSalesPointsPath(businessId: string): string {
  return `${canonicalBusinessDashboardPath(businessId)}/sales-points`;
}

/** Service → POS: on-duty staff open tabs on served points. */
export function canonicalBusinessPosPath(businessId: string): string {
  return `${canonicalBusinessDashboardPath(businessId)}/pos`;
}

/** Service → POS tab workspace: drafts and batches for one open staff tab. */
export function canonicalBusinessPosTabPath(
  businessId: string,
  salesInstanceId: string,
): string {
  return `${canonicalBusinessPosPath(businessId)}/${salesInstanceId}`;
}

export function canonicalBusinessSettingsDeliveryPath(businessId: string): string {
  return `${canonicalBusinessDashboardPath(businessId)}/settings/delivery`;
}

export function canonicalBusinessSettingsMetricsPath(businessId: string): string {
  return `${canonicalBusinessDashboardPath(businessId)}/settings/metrics`;
}

/** Manage → Tax (admin/owner-only). */
export function canonicalBusinessSettingsTaxPath(businessId: string): string {
  return `${canonicalBusinessDashboardPath(businessId)}/settings/tax`;
}

export function canonicalBusinessSettingsAddressPath(businessId: string): string {
  return `${canonicalBusinessDashboardPath(businessId)}/settings/address`;
}

export function canonicalBusinessSettingsOpenHoursPath(businessId: string): string {
  return `${canonicalBusinessDashboardPath(businessId)}/settings/open-hours`;
}

/** Customer dashboard — the signed-in User's landing page. */
export function canonicalCustomerDashboardPath(): string {
  return "/dashboard";
}

/** Customer account area; every destination is session-derived (no User id). */
export function canonicalAccountPath(): string {
  return "/account";
}

export function canonicalAccountProfilePath(): string {
  return `${canonicalAccountPath()}/profile`;
}

export function canonicalAccountAddressPath(): string {
  return `${canonicalAccountPath()}/address`;
}

export function canonicalAccountSecurityPath(): string {
  return `${canonicalAccountPath()}/security`;
}

export function canonicalAccountNotificationsPath(): string {
  return `${canonicalAccountPath()}/notifications`;
}

/** Account-scoped settings; the account sidebar owns the first entry. */
export function canonicalAccountPreferencesPath(): string {
  return `${canonicalAccountPath()}/preferences`;
}

/** Account order history; a placeholder until the orders surface ships. */
export function canonicalAccountOrdersPath(): string {
  return `${canonicalAccountPath()}/orders`;
}

export function canonicalCustomerFavoritesPath(): string {
  return "/favorites";
}

/** Public privacy notice, reachable without a session and by signed-in visitors. */
export function canonicalPrivacyNoticePath(): string {
  return "/legal/privacy";
}

/** Public account terms, reachable without a session and by signed-in visitors. */
export function canonicalTermsPath(): string {
  return "/legal/terms";
}

/** Customer | Business mode selection. */
export function canonicalModePath(): string {
  return "/mode";
}

/** Retired employee shell URLs kept as compatibility redirects (ADR-0013). */
export function canonicalEmployeePath(): string {
  return "/employee";
}

export function canonicalEmployeeDashboardPath(): string {
  return `${canonicalEmployeePath()}/dashboard`;
}

export function canonicalEmployeeProfilePath(): string {
  return `${canonicalEmployeePath()}/profile`;
}

/** Default dashboard for a signed-in User; Business is entered through the mode flow. */
export function canonicalDefaultDashboardPath(): string {
  return canonicalCustomerDashboardPath();
}

/** True when `pathname` is `path` or a descendant of it. */
function matchesPath(pathname: string, path: string): boolean {
  return pathname === path || pathname.startsWith(`${path}/`);
}

/**
 * True on routes where the stored Customer | Business mode applies. Covers the
 * session-derived Customer shell, the mode picker, and venue routes, which address
 * a real `businessId` but read the same server-stored mode so guards can reconcile
 * a deep link. The global account area is mode-agnostic and deliberately excluded.
 */
export function isModeScopedPath(pathname: string): boolean {
  return (
    matchesPath(pathname, canonicalCustomerDashboardPath()) ||
    matchesPath(pathname, canonicalCustomerFavoritesPath()) ||
    matchesPath(pathname, canonicalModePath()) ||
    businessIdFromPathname(pathname) !== undefined
  );
}
