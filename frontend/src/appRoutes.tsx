/**
 * Route tree — see `App.tsx` for high-level map. Export **`AppRoutes`** for tests (`MemoryRouter`).
 *
 * Shells use guards from `routes/AuthRouteGuards.tsx` (documented there). Redirect helpers for
 * legacy `/app` and catch-all use `routes/canonicalPaths.ts` so URLs stay dashboard-first.
 */
import { lazy, Suspense } from "react";
import { Navigate, Route, Routes, useLocation, useParams } from "react-router-dom";
import { useAuth } from "@/auth/store/AuthContext";
import { AppPendingShell } from "@/components/AppPendingShell";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import BusinessLayout from "@/layouts/BusinessLayout";
import CustomerAccountLayout from "@/layouts/CustomerAccountLayout";
import CustomerLayout from "@/layouts/CustomerLayout";
import PublicLayout from "@/layouts/PublicLayout";
import RecoveryLayout from "@/layouts/RecoveryLayout";
import AccessDenied from "@/pages/AccessDenied";
import NotFoundPage from "@/pages/NotFoundPage";
import SelectUserModePage from "@/pages/SelectUserModePage";
import CustomerMarketingPage from "@/pages/marketing/CustomerMarketingPage";
import BusinessMarketingPage from "@/pages/marketing/BusinessMarketingPage";
import {
  BusinessRouteShell,
  CustomerRouteShell,
  ProtectedRoute,
  PublicOnlyRoute,
  SessionLoading,
} from "@/routes/AuthRouteGuards";
import { EmployeeDashboardRedirect } from "@/routes/EmployeeRedirects";
import {
  canonicalAccountNotificationsPath,
  canonicalAccountProfilePath,
  canonicalCustomerDashboardPath,
  canonicalCustomerFavoritesPath,
  canonicalDefaultDashboardPath,
  canonicalEmployeeDashboardPath,
  canonicalEmployeePath,
  canonicalEmployeeProfilePath,
  canonicalModePath,
  isLikelyMongoObjectIdString,
} from "./routes/canonicalPaths";

const LoginPage = lazy(() => import("@/pages/LoginPage"));
const SignUpPage = lazy(() => import("@/pages/SignUpPage"));
const ForgotPasswordPage = lazy(() => import("@/pages/ForgotPasswordPage"));
const ResetPasswordPage = lazy(() => import("@/pages/ResetPasswordPage"));
const ConfirmEmailPage = lazy(() => import("@/pages/ConfirmEmailPage"));
const ConfirmEmailChangePage = lazy(
  () => import("@/pages/ConfirmEmailChangePage"),
);
const RequestEmailConfirmationPage = lazy(
  () => import("@/pages/RequestEmailConfirmationPage"),
);
const PrivacyNoticePage = lazy(
  () => import("@/pages/legal/PrivacyNoticePage"),
);
const TermsPage = lazy(() => import("@/pages/legal/TermsPage"));
const BusinessDashboardPage = lazy(() => import("@/pages/business/BusinessDashboardPage"));
const BusinessCompanyPage = lazy(
  () => import("@/pages/business/BusinessCompanyPage"),
);
const BusinessPeoplePage = lazy(
  () => import("@/pages/business/BusinessPeoplePage"),
);
const BusinessMenuPage = lazy(
  () => import("@/pages/business/BusinessMenuPage"),
);
const BusinessSalesPointsPage = lazy(
  () => import("@/pages/business/BusinessSalesPointsPage"),
);
const BusinessPosPage = lazy(
  () => import("@/pages/business/BusinessPosPage"),
);
const BusinessPosTabPage = lazy(
  () => import("@/pages/business/BusinessPosTabPage"),
);
const BusinessDeliverySettingsPage = lazy(
  () => import("@/pages/business/BusinessDeliverySettingsPage"),
);
const BusinessMetricsSettingsPage = lazy(
  () => import("@/pages/business/BusinessMetricsSettingsPage"),
);
const BusinessTaxSettingsPage = lazy(
  () => import("@/pages/business/BusinessTaxSettingsPage"),
);
const BusinessAddressSettingsPage = lazy(
  () => import("@/pages/business/BusinessAddressSettingsPage"),
);
const BusinessOpenHoursSettingsPage = lazy(
  () => import("@/pages/business/BusinessOpenHoursSettingsPage"),
);
const BusinessProfileSettingsPage = lazy(
  () => import("@/pages/business/BusinessProfileSettingsPage"),
);
const CustomerProfilePage = lazy(() => import("@/pages/customer/CustomerProfilePage"));
const CustomerAddressPage = lazy(() => import("@/pages/customer/CustomerAddressPage"));
const CustomerSecurityPage = lazy(
  () => import("@/pages/customer/CustomerSecurityPage"),
);
const CustomerPreferencesPage = lazy(
  () => import("@/pages/customer/CustomerPreferencesPage"),
);
const CustomerOrdersPage = lazy(
  () => import("@/pages/customer/CustomerOrdersPage"),
);
const CustomerFavoritesPage = lazy(() => import("@/pages/customer/CustomerFavoritesPage"));
const CustomerDashboardPage = lazy(() => import("@/pages/customer/CustomerDashboardPage"));
const NotificationsInboxPage = lazy(
  () => import("@/pages/notifications/NotificationsInboxPage"),
);
// Dev-only review surface: the static `DEV` check lets the production build
// drop the dynamic imports, their chunks, and the gallery's locale copy.
const DevThemeGalleryPage = import.meta.env.DEV
  ? lazy(async () => {
      const [{ default: Page }, { registerThemeGalleryResources }] =
        await Promise.all([
          import("@/pages/dev/ThemeGalleryPage"),
          import("@/pages/dev/themeGalleryResources"),
        ]);
      const { default: appI18n } = await import("@/i18n/i18n");
      registerThemeGalleryResources(appI18n);
      return { default: Page };
    })
  : null;

function LegacyAppRedirect() {
  const { state } = useAuth();
  if (!state.user) {
    return <Navigate to="/login" replace />;
  }
  return <Navigate to={canonicalDefaultDashboardPath()} replace />;
}

type LegacyUserShell = "customer" | "employee" | "mode";

const LEGACY_USER_PATHS: Record<
  LegacyUserShell,
  Readonly<Record<string, string>>
> = {
  mode: { "": canonicalModePath() },
  customer: {
    "": canonicalCustomerDashboardPath(),
    dashboard: canonicalCustomerDashboardPath(),
    profile: canonicalAccountProfilePath(),
    favorites: canonicalCustomerFavoritesPath(),
  },
  employee: {
    "": canonicalEmployeePath(),
    dashboard: canonicalEmployeeDashboardPath(),
    profile: canonicalEmployeeProfilePath(),
  },
};

/**
 * Map a legacy `/:userId/<shell>/*` URL to its session-derived path, or `null` when the
 * remainder is unknown. Legacy URLs exist only so old bookmarks keep working (ADR-0013).
 */
function legacyUserPath(
  shell: LegacyUserShell,
  splat: string | undefined,
): string | null {
  const segment = (splat ?? "").replace(/\/+$/, "");
  const paths = LEGACY_USER_PATHS[shell];
  return Object.prototype.hasOwnProperty.call(paths, segment)
    ? paths[segment]
    : null;
}

/**
 * Redirects retired `/:userId/...` URLs when the id looks like a Mongo ObjectId. Unknown
 * shapes render the 404 page rather than guessing a destination.
 */
function LegacyUserRouteRedirect({ shell }: { shell: LegacyUserShell }) {
  const { userId, "*": splat } = useParams();
  const { search, hash } = useLocation();

  if (!isLikelyMongoObjectIdString(userId)) {
    return <NotFoundPage />;
  }

  const target = legacyUserPath(shell, splat);
  if (!target) {
    return <NotFoundPage />;
  }

  return <Navigate to={`${target}${search}${hash}`} replace />;
}

function CatchAllRedirect() {
  const { state } = useAuth();

  if (state.status === "loading" || state.status === "idle") {
    return <SessionLoading />;
  }

  // Unknown URL: show the dedicated 404 page instead of redirecting.
  return <NotFoundPage />;
}

function PublicIndexRoute() {
  const { state } = useAuth();

  if (state.status === "loading" || state.status === "idle") {
    return <SessionLoading />;
  }

  // Once authenticated, `/` is not a stable landing page for the app shell.
  // Send the user to their actor dashboard instead.
  if (state.status === "authenticated" && state.user) {
    return <Navigate to={canonicalDefaultDashboardPath()} replace />;
  }

  return <CustomerMarketingPage />;
}

function PublicBusinessRoute() {
  const { state } = useAuth();

  if (state.status === "loading" || state.status === "idle") {
    return <SessionLoading />;
  }

  if (state.status === "authenticated" && state.user) {
    return <Navigate to={canonicalDefaultDashboardPath()} replace />;
  }

  return <BusinessMarketingPage />;
}

/** Compose with `BrowserRouter` (app) or `MemoryRouter` (tests). */
export function AppRoutes() {
  return (
    <ErrorBoundary>
      <Suspense fallback={<AppPendingShell variant="route" />}>
        <Routes>
          <Route path="/" element={<PublicLayout />}>
            <Route index element={<PublicIndexRoute />} />
            <Route
              path="login"
              element={
                <PublicOnlyRoute>
                  <LoginPage />
                </PublicOnlyRoute>
              }
            />
            <Route
              path="signup"
              element={
                <PublicOnlyRoute>
                  <SignUpPage />
                </PublicOnlyRoute>
              }
            />
            <Route path="legal/privacy" element={<PrivacyNoticePage />} />
            <Route path="legal/terms" element={<TermsPage />} />
            <Route path="business" element={<PublicBusinessRoute />} />
          </Route>

          {/**
           * Email / recovery flows: no `PublicLayout` footer; global navbar omitted via `AppRootShell`.
           * Forgot, reset, and confirm must work even when a session cookie exists,
           * so the Security page's no-proof fallback can reach the reset flow.
           */}
          <Route element={<RecoveryLayout />}>
            <Route path="forgot-password" element={<ForgotPasswordPage />} />
            <Route path="reset-password" element={<ResetPasswordPage />} />
            <Route path="confirm-email" element={<ConfirmEmailPage />} />
            <Route
              path="confirm-email-change"
              element={<ConfirmEmailChangePage />}
            />
            <Route
              path="request-email-confirmation"
              element={
                <PublicOnlyRoute>
                  <RequestEmailConfirmationPage />
                </PublicOnlyRoute>
              }
            />
          </Route>

          <Route path="/access-denied" element={<AccessDenied />} />

          {DevThemeGalleryPage ? (
            <Route path="/dev/themes" element={<DevThemeGalleryPage />} />
          ) : null}

          {/*
           * Retired venue inbox URL: notifications are User-scoped, so old links
           * land in the global account inbox without entering the venue shell.
           */}
          <Route
            path="/business/:businessId/notifications"
            element={
              <ProtectedRoute>
                <Navigate to={canonicalAccountNotificationsPath()} replace />
              </ProtectedRoute>
            }
          />

          <Route
            path="/business/:businessId"
            element={
              <BusinessRouteShell>
                <BusinessLayout />
              </BusinessRouteShell>
            }
          >
            <Route index element={<Navigate to="dashboard" replace />} />
            <Route path="dashboard" element={<BusinessDashboardPage />} />
            <Route path="people" element={<BusinessPeoplePage />} />
            <Route path="menu" element={<BusinessMenuPage />} />
            <Route path="sales-points" element={<BusinessSalesPointsPage />} />
            <Route path="pos" element={<BusinessPosPage />} />
            <Route path="pos/:salesInstanceId" element={<BusinessPosTabPage />} />
            <Route path="company" element={<BusinessCompanyPage />} />
            <Route
              path="settings/profile"
              element={<BusinessProfileSettingsPage />}
            />
            <Route
              path="settings/delivery"
              element={<BusinessDeliverySettingsPage />}
            />
            <Route
              path="settings/metrics"
              element={<BusinessMetricsSettingsPage />}
            />
            <Route
              path="settings/tax"
              element={<BusinessTaxSettingsPage />}
            />
            <Route path="settings/address" element={<BusinessAddressSettingsPage />} />
            <Route
              path="settings/open-hours"
              element={<BusinessOpenHoursSettingsPage />}
            />
          </Route>

          <Route
            path="/mode"
            element={
              <ProtectedRoute>
                <SelectUserModePage />
              </ProtectedRoute>
            }
          />

          <Route
            element={
              <CustomerRouteShell>
                <CustomerLayout />
              </CustomerRouteShell>
            }
          >
            <Route path="dashboard" element={<CustomerDashboardPage />} />
            <Route path="favorites" element={<CustomerFavoritesPage />} />
          </Route>

          {/*
           * The account area is the single global User surface. It is not guarded
           * by Customer mode: every destination opens from either mode without
           * changing the stored mode (ADR-0018).
           */}
          <Route
            element={
              <ProtectedRoute>
                <CustomerAccountLayout />
              </ProtectedRoute>
            }
          >
            <Route
              path="account"
              element={<Navigate to={canonicalAccountProfilePath()} replace />}
            />
            <Route path="account/profile" element={<CustomerProfilePage />} />
            <Route path="account/address" element={<CustomerAddressPage />} />
            <Route
              path="account/security"
              element={<CustomerSecurityPage />}
            />
            <Route
              path="account/notifications"
              element={<NotificationsInboxPage />}
            />
            <Route
              path="account/preferences"
              element={<CustomerPreferencesPage />}
            />
            <Route path="account/orders" element={<CustomerOrdersPage />} />
          </Route>

          {/* Retired customer profile URL — old bookmarks land in the account area. */}
          <Route
            path="profile"
            element={<Navigate to={canonicalAccountProfilePath()} replace />}
          />

          {/* Retired employee shell — compatibility redirects only (no layout). */}
          <Route
            path="/employee"
            element={
              <ProtectedRoute>
                <EmployeeDashboardRedirect />
              </ProtectedRoute>
            }
          />
          <Route
            path="/employee/dashboard"
            element={
              <ProtectedRoute>
                <EmployeeDashboardRedirect />
              </ProtectedRoute>
            }
          />
          <Route
            path="/employee/profile"
            element={
              <ProtectedRoute>
                <Navigate to={canonicalAccountProfilePath()} replace />
              </ProtectedRoute>
            }
          />

          {/* Retired id-based URLs (ADR-0013) — keep old bookmarks working. */}
          <Route
            path="/:userId/mode"
            element={<LegacyUserRouteRedirect shell="mode" />}
          />
          <Route
            path="/:userId/customer/*"
            element={<LegacyUserRouteRedirect shell="customer" />}
          />
          <Route
            path="/:userId/employee/*"
            element={<LegacyUserRouteRedirect shell="employee" />}
          />

          <Route
            path="/app"
            element={
              <ProtectedRoute>
                <LegacyAppRedirect />
              </ProtectedRoute>
            }
          />

          <Route path="*" element={<CatchAllRedirect />} />
        </Routes>
      </Suspense>
    </ErrorBoundary>
  );
}
