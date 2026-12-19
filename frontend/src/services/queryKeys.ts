/**
 * Central query keys for TanStack Query — use in `useQuery` / `invalidateQueries` to avoid typos.
 *
 * ## Wiring
 * - **`auth.me` / `auth.mode`:** `auth/api.ts` invalidates `me`; `authMode.ts` uses `auth.mode` for
 *   `useAuthModeQuery` / `useSetAuthModeMutation` cache updates.
 * - **`auth.config`:** `auth/api.ts` `useAuthConfigQuery` caches public auth-surface availability.
 * - **`auth.venues`:** `authVenues.ts` caches the signed-in User's accessible venue list for the chrome.
 * - **`schedules.employeeDay`:** `schedulesService.useNextShiftForEmployee`; invalidated from
 *   `SelectUserModePage` when countdown completes (refetch eligibility).
 * - **`schedules.byBusiness`:** reserved for broader schedule UIs; keep keys stable when adding hooks.
 * - **`business.detail`:** profile fetch/edit flows for business settings pages.
 * - **`business.access`:** the signed-in User's effective access snapshot for one venue.
 * - **`employees.byBusiness`:** venue membership list for the People page.
 * - **`subcategories.byBusiness`:** venue subcategory tree for the Menu page.
 * - **`goods.byBusiness`:** venue business-good list for the Menu page.
 * - **`choiceGroups.byBusiness`:** venue choice-group list for the Menu page.
 * - **`salesPoints.byBusiness`:** venue served sales-point list for Manage authoring.
 * - **`portfolio.byUser` / `portfolio.all`:** the customer dashboard’s User-scoped Owner portfolio read.
 * - **`notifications.inbox`:** the session-derived notification inbox, scoped to the signed-in User;
 *   `inboxAll` is the prefix invalidated after an inbox action.
 */
export const queryKeys = {
  auth: {
    me: () => ["auth", "me"] as const,
    mode: () => ["auth", "mode"] as const,
    config: () => ["auth", "config"] as const,
    venues: () => ["auth", "venues"] as const,
  },
  business: {
    detail: (businessId: string) => ["business", "detail", businessId] as const,
    detailAll: () => ["business", "detail"] as const,
    detailPending: () => ["business", "detail", "pending"] as const,
    access: (businessId: string) => ["business", "access", businessId] as const,
    accessPending: () => ["business", "access", "pending"] as const,
  },
  portfolio: {
    all: () => ["portfolio"] as const,
    byUser: (userId: string) => ["portfolio", userId] as const,
  },
  subcategories: {
    byBusiness: (businessId: string) =>
      ["subcategories", "business", businessId] as const,
    byBusinessPending: () => ["subcategories", "business", "pending"] as const,
  },
  goods: {
    byBusiness: (
      businessId: string,
      options: { addOn?: boolean; includeDeleted?: boolean } = {},
    ) =>
      [
        "goods",
        "business",
        businessId,
        options.addOn ?? "all",
        options.includeDeleted ? "withDeleted" : "active",
      ] as const,
    byBusinessPrefix: (businessId: string) =>
      ["goods", "business", businessId] as const,
    byBusinessPending: () => ["goods", "business", "pending"] as const,
  },
  choiceGroups: {
    byBusiness: (businessId: string) =>
      ["choiceGroups", "business", businessId] as const,
    byBusinessPending: () => ["choiceGroups", "business", "pending"] as const,
  },
  salesPoints: {
    byBusiness: (businessId: string) =>
      ["salesPoints", "business", businessId] as const,
    byBusinessPending: () => ["salesPoints", "business", "pending"] as const,
    pos: (businessId: string) => ["salesPoints", "pos", businessId] as const,
    posPending: () => ["salesPoints", "pos", "pending"] as const,
  },
  employees: {
    managementContacts: (businessId: string) =>
      ["employees", "managementContacts", businessId] as const,
    byBusiness: (businessId: string) =>
      ["employees", "business", businessId] as const,
    byBusinessPending: () => ["employees", "business", "pending"] as const,
  },
  schedules: {
    byBusiness: (businessId: string, dayKey?: string) =>
      ["schedules", "business", businessId, dayKey ?? "current"] as const,
    /** Today's rows for one employee — Phase 3.4 countdown / eligibility UI. */
    employeeDay: (businessId: string, employeeId: string, dayKey: string) =>
      ["schedules", "employeeDay", businessId, employeeId, dayKey] as const,
    /** Prefix for invalidating every employee-day entry for the signed-in User. */
    employeeDayAll: () => ["schedules", "employeeDay"] as const,
    employeeDayPending: () => ["schedules", "employeeDay", "pending"] as const,
  },
  advancedTable: {
    businessDashboard: (businessId: string, params: Record<string, unknown>) =>
      ["advancedTable", "businessDashboard", businessId, params] as const,
  },
  orders: {
    bySalesInstance: (salesInstanceId: string) =>
      ["orders", "salesInstance", salesInstanceId] as const,
    bySalesInstancePending: () => ["orders", "salesInstance", "pending"] as const,
  },
  promotions: {
    byBusiness: (businessId: string) =>
      ["promotions", "business", businessId] as const,
    byBusinessPending: () => ["promotions", "business", "pending"] as const,
  },
  salesInstances: {
    detail: (salesInstanceId: string) =>
      ["salesInstances", "detail", salesInstanceId] as const,
    detailPending: () => ["salesInstances", "detail", "pending"] as const,
    billDocument: (salesInstanceId: string) =>
      ["salesInstances", "billDocument", salesInstanceId] as const,
    receiptDocument: (salesInstanceId: string) =>
      ["salesInstances", "receiptDocument", salesInstanceId] as const,
  },
  notifications: {
    inbox: (userId: string) =>
      ["notifications", "inbox", userId] as const,
    inboxPending: () => ["notifications", "inbox", "pending"] as const,
    inboxAll: () => ["notifications", "inbox"] as const,
  },
} as const;
