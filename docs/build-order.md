# Build order — Project Imperium

> **About this document.** This is the **recommended implementation sequence** for Project Imperium. It is not a product subject: it does not redefine behaviour. Behaviour lives in `docs/product/`. Use this file to decide *what to specify and ticket next*. Specs, tickets, and implementation of a row pass the **Spec gate**.

---

## How to use this

1. Work the single phase row that was requested.
2. Open only that row's **Docs to open**, plus [`overview.md`](product/overview.md) for vocabulary and [`docs/coding-standards.md`](coding-standards.md) for the conventions index.
3. Pass the **Spec gate** before writing a spec, splitting tickets, or implementing the row.
4. Mark the row done only when the Spec gate's implement step is true. Where the row has a **Done when** line, that line is true as well. The exit criterion under a phase is the milestone for the whole phase. It does not finish a single row.

## Spec gate

This is the coverage rule for every phase row in this repo. Follow it when a row becomes a spec, a set of tickets, or code, including while a shared skill is running. The spec's **Call-site inventory** names the files. Each ticket names the in-scope files it finishes. A ticket stays open while an acceptance criterion is open. Acceptance lists every in-scope item.

A row is a cut through the linked docs. Those docs are the target state of the whole subject. Finish the slice on every existing place it already applies, and build the new behaviour the row requires end to end for this slice. Behaviour a later row owns stays on that later row.

1. **Inventory.** Search the repo for every model, route, service, job, and screen that already implements the slice or does the opposite of it. Record the file names in the spec under **Call-site inventory**. When the search finds nothing, write that the inventory is empty.

   The inventory is done when every related file is on that list, or the spec states the search found none.

2. **Sort.** Place each inventoried item in the slice, or under **Out of scope** with one reason: the later phase row that owns it, an exception the linked ADR already allows, or code the slice does not touch. Words already in the row (`defer`, `stub`, `can stay`, `no … yet`) start that out-of-scope list.

   Sorting is done when no related file is missing from both lists.

3. **Specify the slice.** For each in-scope item, state the end state, including reads and writes that are not the obvious create or delete route. New behaviour the row requires is specified end to end for this slice: schema, API, tests, and UI when the row includes UI. A stub is specified at the seam the row names.

   The spec is done when each in-scope item has an end state and each deferral names its phase row or ADR exception.

4. **Ticket the inventory.** Each ticket names the in-scope items it finishes, by the file names from the inventory. The last ticket is blocked by the others. Its acceptance fails while any in-scope item still has the old behaviour.

   Tickets are ready when each in-scope item appears on exactly one ticket.

5. **Implement to the criteria.** Close a ticket only when every acceptance criterion is met. The row is finished when every in-scope item matches the slice and the row's **Done when** line is true. A row with no **Done when** line is finished when the slice is true for every in-scope item.

Phase 0 rows carry a **Done when** line because a rail is easy to sample on one route. Later rows use the same test through this gate.

---

**Coverage.** Every written product subject under `docs/product/` (except `_template.md`) appears in the tables below — sometimes more than once, when a later phase deepens an earlier slice. [`overview.md`](product/overview.md) is orientation only, not a build step. The delivery-platform rows 0.14–0.19 cover the engineering decisions in [ADR-0002](adr/0002-container-first-development-environment.md), [ADR-0021](adr/0021-branch-model-and-cicd-pipeline.md), [ADR-0022](adr/0022-production-topology-and-simulated-production.md), and the [environments runbook](operations/environments.md).

**Not separate build steps** (on purpose — do not wait for extra docs):

| Topic | Why it is not its own row |
| --- | --- |
| Allergens | No standalone product file. Stage 1 rules live inside [business-goods](product/business-goods.md), [orders](product/orders.md), and [order-flow](product/order-flow.md) (Phases 3–6). |
| Cash drawers | **Optional hardware on top of the wallet model** — no drawer money subject and no separate row. The **drawer kick**, **manual open**, and per-staff **closing receipt printer override** live in [printers-and-screens](product/printers-and-screens.md); they attach to row 4.2 (connector, override, bill payment/refund) and row 7.5 (manual open, cash movements, cash-out approval). |
| Payment facilitator | **No product doc yet** — future / not stage 1. Stripe Connect is already covered via [payments-and-tax](product/payments-and-tax.md) + ADR-0005. |
| Alcohol / age-assurance packs | **Deferred** by the product docs (ID-at-table, etc.). Stage 1 only has age floors in [privacy](product/privacy.md) / [order-flow](product/order-flow.md). |
| Menu localisation | **Deferred**. Stage 1 is single authored language per field; UI languages are English/Spanish only. |
| Adhesive label printing | **Deferred**. No bag/cup/packaging labels in stage 1; prep tickets, receipts, bills, and kiosk handover tickets only. |
| All-day / production counts | **Deferred**. No aggregated all-ticket view in stage 1; the KDS shows individual tickets. |

---

## Phase 0 — Platform substrate

Engineering and cross-cutting rails every later subject assumes. Prefer ADRs and shared packages over feature UI.

| done | Order | Focus | Slice | Done when | Docs to open |
| --- | --- | --- | --- | --- | --- |
| [x] | 0.1 | Request validation, problem details, shared schemas | Zod validation + problem details rail | Every route that accepts a body, query, or params validates it on the shared Zod rail and returns problem details on failure. | [ADR-0001](adr/0001-zod-request-validation-and-problem-details.md) |
| [x] | 0.2 | Soft-delete conventions | Soft-delete behaviour and reactivation rules | Every current domain model and every ordinary read and write follows ADR-0003; the only physical deletes are the two ADR exceptions; reusing a soft-deleted sign-in identity reactivates that same record after confirmation. Pending-deletion UX and retention purge stay on their later rows. | [ADR-0003](adr/0003-soft-delete.md), [overview](product/overview.md) (soft-delete vocabulary only) |
| [x] | 0.3 | Auth session plumbing stub | Issue/revoke access + refresh sessions | Existing sign-in paths can issue and revoke an access session and a refresh session. Profile, verification, and reset stay in phase 1. | [users](product/users.md), [staff-sessions](product/staff-sessions.md) |
| [x] | 0.4 | Transactional email delivery rail | Send + retry plumbing (no full catalogue UI) | A message can be sent and a failed send retried, and every existing outbound mail uses that rail. Catalogue UI and messages owned by later rows stay on those rows. | [emails](product/emails.md) |
| [x] | 0.5 | Notification persistence + push rail | Inbox store + live push when online | A notification is stored and pushed to an online client, and every existing notification write uses that rail. Inbox UI stays in 1.8. | [notifications](product/notifications.md), [ADR-0006](adr/0006-realtime-transport-and-concurrency.md) |
| [x] | 0.6 | Live transport + blocked writes offline | WebSocket; no offline write queue | Live updates use this WebSocket rail, a disconnected client cannot commit a write, and the client keeps no offline write queue. Surfaces that do not exist yet are added by their own rows. | [realtime-and-concurrency](product/realtime-and-concurrency.md), [ADR-0006](adr/0006-realtime-transport-and-concurrency.md) |
| [x] | 0.7 | Append-only audit entry rail | Who/what/when write API | One append-only API records who, what, and when, and every audited act already in the code writes through it. Acts a later row introduces are audited on that row. | [audit-trail](product/audit-trail.md) |
| [x] | 0.8 | Operational-reason catalogues as data | Closed lists for void, discount, refund, … | The closed catalogues exist as data, and every current void, discount, refund, or reopen path reads them. Flows that do not exist yet are built on their own rows. | [operational-reasons](product/operational-reasons.md) |
| [x] | 0.9 | Feature-flag resolution stub | Default-on kill-switch resolution (no production feature-check consumer yet) | Resolution returns default-on, and every existing feature check calls it. The console and flag-then-plan composition stay in phase 10. | [feature-flags](product/feature-flags.md) |
| [x] | 0.10 | Error monitoring | Unexpected-error reporting | Unexpected server and client errors are reported. Problem-details responses stay ordinary results. | [ADR-0007](adr/0007-sentry-error-monitoring.md) |
| [x] | 0.11 | Frontend styling substrate and migration | Tailwind v4 tokens, two-axis themes, shadcn customisation ladder, style CI guard; migrate the existing UI | No raw palette or arbitrary values outside `src/styles/**` (and arbitrary sizes in `components/ui/**`); allowlist empty; token completeness, contrast, and registry tests pass; `useTheme` + System preference + the Preferences appearance controls work (theme mode is a User preference per ADR-0017); `/dev/themes` renders default light and dark. | [styling](conventions/styling.md), [ADR-0010](adr/0010-tailwind-theme-architecture.md) |
| [x] | 0.12 | Internationalization rail and migration | English/Spanish UI, locale files, formatting, server-copy mapping | Every first-party user-facing frontend string resolves through i18next in both `en` and `es` (third-party/vendor copy excepted); `en`/`es` key sets and interpolation placeholders match under test; no hardcoded first-party copy; dates, numbers, and currency follow the active UI language and Business currency; the SPA maps server failures to localized copy instead of rendering raw English problem details. Recipient-language email is wired on 1.7. | [i18n](conventions/i18n.md), [overview](product/overview.md) (language and currency), [emails](product/emails.md) (language) |
| [x] | 0.13 | Shared attempt-idempotency rail and retrofit of already-built mutating routes | One keyed-attempt rail for `/api/v1` writes, plus a retrofit pass over every mutating route already built in Phases 0–3.6 | Every currently registered `/api/v1` mutating route is classified keyed, natural, or auth/session per ADR-0020. Every keyed route requires `Idempotency-Key` and replays completed outcomes through the shared rail; natural and auth/session routes keep their listed behaviour. No client `paymentId` or local venue-create/profile-save retry pattern remains, and first-party clients mint one key per intentional act and reuse it on retry. | [ADR-0020](adr/0020-api-attempt-idempotency.md), [realtime-and-concurrency](product/realtime-and-concurrency.md) |
| [ ] | 0.14 | Container-first development environment hardening | Pin the base image, one shared dev image, loopback/overridable ports and per-clone compose project names, editor devcontainer, dependency-refresh flow | A fresh clone starts with `docker compose up --build`; backend and frontend build/run from one shared image; published dev ports bind `127.0.0.1` and can be overridden per clone/worktree with a distinct compose project name; the devcontainer makes editor typecheck/lint resolve the container's `node_modules`; dependency changes refresh through `down -v` + rebuild; the shared-Atlas test/seed/script guardrails remain true and all workspace READMEs match the container-first workflow. | [ADR-0002](adr/0002-container-first-development-environment.md), [environments runbook](operations/environments.md) |
| [ ] | 0.15 | Production backend build and proxy-header handling | Compiled backend production start path plus reverse-proxy header handling | The backend builds to runnable JavaScript with a production start path that needs no `tsx`, watch mode, or dev dependency; `/health` works from the compiled output; `trustProxy`/`X-Forwarded-*` handling is implemented and tested for client IP, protocol, redirects and secure cookies behind the proxy without changing direct/local behaviour. | [ADR-0022](adr/0022-production-topology-and-simulated-production.md), [environments runbook](operations/environments.md) |
| [ ] | 0.16 | Production image and single-origin production stack | Multi-stage production image; `docker-compose.prod.yml`; TLS reverse proxy serving the SPA and proxying `/api` + WebSocket; production-only networking | The multi-stage image contains production dependencies only and no bind-mounted source; the production compose stack runs with its own project name/ports, restart policy, healthchecks and runtime env; only the reverse proxy publishes ports, TLS terminates there, `/api` and the live WebSocket work through it, and the committed `_headers`/COOP requirement is honored; the stack starts locally on the designated host separately from dev stacks. | [ADR-0022](adr/0022-production-topology-and-simulated-production.md), [environments runbook](operations/environments.md), [frontend README](../frontend/README.md) (Google sign-in COOP) |
| [ ] | 0.17 | CI checks, release pipeline and branch protections | GitHub-hosted Actions checks on `main`; protected `main`/`production`; `production` merge re-runs checks, builds SHA-tagged images and pushes to GHCR | PRs and pushes to `main` run the required checks (typecheck, lint, tests, frontend production build, production image build) and `main` cannot merge while they fail; nothing deploys from `main`; `production` is source-only and only advances by merging `main`; merging triggers the repeated checks plus multi-stage image build and SHA-tagged (never `latest`) GHCR push; branch protections and the GitHub `production` Environment secrets exist; no self-hosted runner is registered; stale branches such as `origin/backend` are removed. | [ADR-0021](adr/0021-branch-model-and-cicd-pipeline.md), [environments runbook](operations/environments.md) |
| [ ] | 0.18 | Local pull-based deploy agent with smoke check and rollback | Deploy agent on the designated host, release hook, active/prior SHA tracking, smoke check, automatic and manual rollback | The agent uses a read-only GHCR/GitHub token, polls for the newest successful protected `production` build, pulls its SHA-tagged images, invokes the optional `npm run release --workspace backend` hook before switching traffic (idempotent/forward-only; initial no-op; failure blocks deploy), starts the production compose stack and records active/prior SHAs; its post-deploy smoke check covers the health endpoint and frontend entry through the proxy; a failed smoke check automatically redeploys the prior SHA and marks the deploy failed; an emergency rollback entry point redeploys a recorded prior SHA; no Actions job or runner credentials exist on the host. | [ADR-0021](adr/0021-branch-model-and-cicd-pipeline.md), [ADR-0022](adr/0022-production-topology-and-simulated-production.md), [environments runbook](operations/environments.md) |
| [ ] | 0.19 | Simulated production bring-up and release drill | Bring up `https://app.restaurant-pos.local` on the designated host and rehearse the full release flow | A developer machine reaches the simulated production URL with trusted local CA, hosts/LAN mapping and TLS/secure-cookie/proxy-header behaviour verified; the host production env file is provisioned from GitHub `production` Environment secrets and rotation is documented with no secrets in the repository or images; merging to `production` deploys automatically, smoke-checks and serves the new SHA; normal rollback and automatic smoke-failure rollback are rehearsed; the existing shared Atlas database stays temporary and the dedicated production database remains an env-value-only switch. | [ADR-0022](adr/0022-production-topology-and-simulated-production.md), [ADR-0021](adr/0021-branch-model-and-cicd-pipeline.md), [environments runbook](operations/environments.md) |

**Delivery-platform out of scope after 0.19:** creating a dedicated production Atlas database and moving to a real production host/domain are environment-value and host swaps, not new code rows; container-command wrapper scripts are optional convenience and are not required to close 0.14.

**Exit criteria:** a signed-in request can hit an authenticated API, soft-delete a record, send a test email, write a notification, push a live event, and record an audit entry, and the frontend styling and internationalization rails are in place — without any venue POS yet. The container-first development environment, CI checks, production image/proxy stack and simulated production release flow are in place. A row is done when its **Done when** cell and the Spec gate are both true.

**Frontend gate:** rows 0.11 and 0.12 block every Phase 1 row that adds or changes frontend UI. New screens start on the token and theme system and ship with English and Spanish copy; they do not add to either migration backlog.

---

## Phase 1 — Identity, access, and customer chrome

Stand up who people are, what access they hold, and the shared customer surface. Business creation and the Business surface are Phase 2.

| done | Order | Slice | Docs to open |
| --- | --- | --- | --- |
| [x] | 1.1 | Sign-up / sign-in with email and password or Google, email verify, password reset, User profile (including language and theme preferences), Owner + Company creation hooks, sessions | [users](product/users.md) |
| [x] | 1.2 | Privacy notice acceptance at account create; birth date; marketing consent off-by-default | [privacy](product/privacy.md), [users](product/users.md) (accept-to-create / birth-date hooks only) |
| [x] | 1.3 | One User per browser session; peer multi-session; no shared login / PIN / quick-switch | [staff-sessions](product/staff-sessions.md) |
| [x] | 1.4 | Five layers, job-role → layer map, Owner access = admin-equivalent; thin capability catalogue | [access-and-permissions](product/access-and-permissions.md) |
| [x] | 1.5 | Membership record; Free = Owner-only Business is enough; hire flow can stay minimal | [employees](product/employees.md), [access-and-permissions](product/access-and-permissions.md) (layers on membership) |
| [x] | 1.6 | Customer chrome; global mode-agnostic account area (Profile, Address, Notifications, Preferences, Orders placeholder); Customer \| Business toggle shell and venue-tab shell (Business chrome becomes usable in Phase 2) | [user-navigation](product/user-navigation.md), [users](product/users.md) (account area and order-history ownership) |
| [x] | 1.7 | Wire verify / reset / business-contact verify to the Phase 0 email rail, in the recipient's language preference with English fallback | [emails](product/emails.md) (which messages and language), [users](product/users.md) (language preference), [business](product/business.md) (contact email verify) |
| [x] | 1.8 | Inbox UI against the Phase 0 notification rail | [notifications](product/notifications.md) |
| [x] | 1.9 | Shared auth entry and post-auth landing: plain `/login` and `/signup` (no audience-scoped auth URLs), safe internal `returnTo`, and verified Google origin + COOP hosting setup; no business-specific sign-up | [users](product/users.md), [user-navigation](product/user-navigation.md) |
| [x] | 1.10 | Sign-in email change: re-authenticate with password or Google, confirm the new address, cooldown, notify the old address, enforce active-account uniqueness, revoke other sessions | [users](product/users.md) (§3.7), [emails](product/emails.md) |
| [x] | 1.11 | Phase 1 hardening (owns #296) and **blocks Phase 3**: deny-by-default `/api/v1` authorization with one public allowlist; retire unsafe legacy mutations; business-edit field matrix and Manage visibility; request cooldowns and honest signup/email-change outcomes; localized notification content; production COOP; named DTOs and hygiene. In-scope inventory is the route/auth rail, identity-safety routes, business-edit authorization, account-email flow, notification content, COOP artifact, and hygiene files listed under **Phase 1 hardening inventory** below, plus `docs/build-order.md` and [ADR-0016](adr/0016-deny-by-default-api-authorization.md). | [ADR-0016](adr/0016-deny-by-default-api-authorization.md), [users](product/users.md), [business](product/business.md), [notifications](product/notifications.md), [emails](product/emails.md), [user-navigation](product/user-navigation.md), [access-and-permissions](product/access-and-permissions.md) |

**Phase 1 hardening coverage:** rows 1.1, 1.6, 1.7, 1.8, and 1.9, and the business-edit authorization slice of 2.1 and 2.5, were reopened while 1.11 was open. 1.11 closes those gaps, so the rows remain done and are recorded as covered by 1.11. [ADR-0016](adr/0016-deny-by-default-api-authorization.md) records the public allowlist and the retired legacy mutations.

**Deferrals from completed Phase 1 rows:** 1.2 leaves marketing-consent UI and birth-date age gates to 11.2 and DSAR to 11.5; 1.4 leaves layer override, per-user capability storage, the full catalogue, assignment UI, and the manager-demotes-manager rule to 7.2, and the shift-role/on-duty effective layer and multi-venue entry gate to 7.4/7.7; 1.5 leaves hire-with-unknown-email and full HR fields to 7.1 and plan quotas/caps to 10.3/10.7; 1.10 leaves account-exists email localization to 11.3. 1.3 has no open deferral in this slice.

### Phase 1 hardening inventory (row 1.11)

**Route/auth rail:** `backend/src/server.ts`, `backend/src/routes/v1/index.ts`, every registered `backend/src/routes/v1/*.ts`, `backend/src/auth/middleware.ts`, `backend/src/auth/businessAccess.ts`, `backend/src/access/requireBusinessLayer.ts`, `backend/src/errors/appError.ts`, `backend/src/errors/problemDetails.ts`, `backend/tests/helpers/app.ts`, `backend/tests/helpers/auth.ts`, `backend/tests/helpers/problemDetails.ts`, and `backend/tests/routes/*.ts` auth-refusal coverage.

**Identity safety:** `backend/src/routes/v1/users.ts`, `backend/src/routes/v1/notifications.ts`, `backend/src/communications/services/notificationService.ts`, `backend/src/communications/repositories/notificationRepository.ts`, `backend/src/models/user.ts`, `backend/src/models/employee.ts`, `backend/src/models/softDelete.ts`, `backend/tests/routes/users.test.ts`, `backend/tests/routes/notifications.test.ts`, `backend/tests/routes/notificationsInbox.test.ts`, `backend/tests/communications/*.test.ts`, and `backend/tests/models/softDeleteContracts.test.ts`.

**Business edit authorization:** `backend/src/routes/v1/business.ts`, `packages/schemas/business.ts`, `backend/src/access/resolveEffectiveAccess.ts`, `backend/src/access/requireBusinessLayer.ts`, `frontend/src/layouts/BusinessLayout.tsx`, `frontend/src/appRoutes.tsx`, `frontend/src/pages/business/*SettingsPage.tsx`, `frontend/src/services/business/businessProfileApi.ts`, `frontend/src/services/business/businessProfilePayload.ts`, `frontend/src/hooks/useBusinessProfileSettingsController.ts`, `frontend/src/services/employees/employeesService.ts`, `frontend/src/components/ModeToggle.tsx`, `frontend/src/routes/AuthRouteGuards.tsx`, the `en`/`es` `business`, `nav`, and `mode` locale files, `backend/tests/routes/business.test.ts`, `backend/tests/routes/businessProfileUpdateActor.test.ts`, `frontend/src/pages/business/__tests__/*.test.tsx`, `frontend/src/layouts/__tests__/BusinessLayout.test.tsx`, `frontend/src/__tests__/shellAcceptance.test.tsx`, and `frontend/src/pages/customer/__tests__/CustomerBusinessSwitch.test.tsx`.

**Account email correctness:** `backend/src/auth/requestEmailConfirmation.ts`, `backend/src/auth/requestPasswordReset.ts`, `backend/src/auth/requestEmailChange.ts`, `backend/src/auth/authEmailTokenFlow.ts`, `backend/src/auth/emailTemplates.ts`, `backend/src/business/businessContactEmail.ts`, `backend/src/models/user.ts`, `backend/src/routes/v1/auth.ts`, `frontend/src/components/ChangeEmailDialog.tsx`, `frontend/src/pages/customer/CustomerProfilePage.tsx`, the `en`/`es` `auth` and `customer` locale files, `backend/tests/routes/requestEmailConfirmation.test.ts`, `backend/tests/routes/requestPasswordReset.test.ts`, `backend/tests/routes/authSignupConfirmation.test.ts`, `backend/tests/routes/requestEmailChange.test.ts`, `backend/tests/routes/businessContactVerification.test.ts`, and `frontend/src/pages/customer/__tests__/CustomerProfilePage.test.tsx`.

**Notification language:** `backend/src/models/notification.ts`, `backend/src/communications/dispatchEvent.ts`, `backend/src/communications/services/notificationService.ts`, `backend/src/communications/inbox/notificationInbox.ts`, `backend/src/communications/channels/inAppChannel.ts`, `backend/src/communications/channels/liveInAppChannel.ts`, `backend/src/communications/channels/liveInAppEvents.ts`, `backend/src/communications/templates/*.ts`, `backend/src/communications/types.ts`, `packages/interfaces/INotification.ts`, `packages/schemas/notifications.ts`, `backend/src/routes/v1/notifications.ts`, `frontend/src/pages/notifications/NotificationsInboxPage.tsx`, `frontend/src/services/notifications/notificationsService.ts`, the `en`/`es` `common` locale files, `backend/tests/communications/*.test.ts`, `backend/tests/routes/notificationsInbox.test.ts`, `frontend/src/pages/notifications/__tests__/NotificationsInboxPage.test.tsx`, and `frontend/src/services/notifications/__tests__/notificationsService.test.ts`.

**COOP:** `frontend/public/_headers`, `frontend/vite.config.ts`, `frontend/README.md`, and the existing header regression test.

**Hygiene:** `backend/src/owners/ownerCompanyCreation.ts`, `frontend/src/pages/business/people/MembershipTable.tsx`, `frontend/src/lib/calendarDate.ts`, `frontend/src/lib/employeeModeSchedule.ts`, `packages/access.ts`, `backend/src/auth/liveTicketStore.ts`, `frontend/src/auth/google.ts`, `backend/src/employees/membershipSelfView.ts`, `backend/src/routes/v1/notificationsLive.ts`, `backend/src/auth/employeeMembership.ts`, `backend/src/auth/googleSignIn.ts`, `backend/src/auth/requestEmailChange.ts`, `backend/src/business/businessContactEmail.ts`, `frontend/src/auth/sessionSync.ts`, and `frontend/src/services/authModeSync.ts`, with the matching unit and integration tests.

**Build-order/docs:** `docs/build-order.md` and `docs/adr/0016-deny-by-default-api-authorization.md`.

**Exit criteria:** a user can register, sign in with email/password or Google, hold identity and access layers, and use the customer chrome and global account area; no venue exists yet. The public Business marketing page advertises the product but routes to the same shared auth entry. Row 1.11 blocks Phase 3 until the hardening slice passes its full acceptance sweep.

---

## Phase 2 — Business creation and Owner portfolio

Business creation is a core capability, not a footnote of identity. The User creates one or more Businesses (venues); each Business belongs to a Company under that User's Owner. Nothing later can trade until this phase is real.

| done | Order | Slice | Docs to open |
| --- | --- | --- | --- |
| [x] | 2.1 | Draft-capable Business contract + registration API: first venue creates the Owner, first Company, and a draft Business from trade name, country, and currency. Legal/tax identity belongs to the Company; venue profile, contact, and address may stay incomplete. | [business](product/business.md), [users](product/users.md) (Owner / Company only) |
| [x] | 2.2 | Add venue for subsequent Businesses: reuse the Owner and choose join an existing Company or form a new one; the server requires an explicit Company choice and rejects a request supplying neither an existing Company nor a new-Company payload; a User may own multiple Businesses across multiple Companies in the same country. | [business](product/business.md), [users](product/users.md) (Owner / Company) |
| [x] | 2.3 | Owner portfolio API + customer dashboard: "Add your venue" when the User owns none; venue list and "Open business" when they own one or more. | [business](product/business.md), [user-navigation](product/user-navigation.md) |
| [x] | 2.4 | Company page: edit the Company's legal name and tax number, list its venues, and add a venue to that Company | [business](product/business.md), [users](product/users.md) (Company fields) |
| [x] | 2.5 | Minimal Customer \| Business switch: enter Business mode and open an owned venue's Business shell; full Owner chrome and venue tabs stay on their later row | [user-navigation](product/user-navigation.md), [users](product/users.md) (mode eligibility) |
| [x] | 2.6 | Incomplete-profile warning: show that the draft must be completed before go-live, with a link to the completion surface; go-live itself remains Phase 3. Real incomplete-profile clearance depends on row 1.7 business-contact verification. | [business](product/business.md) |

**Exit criteria:** a signed-in user with no Business can add a draft venue from the customer dashboard; the venue appears in their portfolio and the Customer | Business switch opens it. A user with an existing venue can add another to an existing Company or a new one. Every draft shows the complete-profile-before-go-live warning. Plan venue caps are intentionally still deferred to Phase 10.

---

## Phase 3 — First closed money loop (dine-in)

One venue can sell a served night: menu → open table → send orders → take payment → receipt → close the day. **This is the first “app that earns.”**

| done | Order | Slice | Docs to open |
| --- | --- | --- | --- |
| [x] | 3.1 | **Simple** on-menu items only (no recipe/combo composition): identity, selling price, required **tax category** (rates stay on 3.5), main category + subcategory tree, preparation time, on-menu, global **add-on** flag/list, reusable **choice groups** (assign to goods), and day-of **Manually unavailable (86)**. **Stub:** create/edit simple goods with **zero components** (no supplier link, no derived cost, no derived allergens). Auto **Sold out** from stock does not fire yet. **Defer** to Phase 6 / 6.5: supplier components, recipes, combos, modifiable ingredients / `No`, derived cost and allergens, and stock-driven Sold out (including manager confirmation). | [business-goods](product/business-goods.md), [payments-and-tax](product/payments-and-tax.md) (tax-category catalogue only) |
| [x] | 3.2 | Served points (table/bar/…); open staff tab; one-open rule; receiver-initiated tab handover with accept/decline notifications; QR can exist unused | [sales-points-and-instances](product/sales-points-and-instances.md), [notifications](product/notifications.md), [staff-sessions](product/staff-sessions.md) |
| [x] | 3.3 | Void, invitation, manual discount catalogues live | [operational-reasons](product/operational-reasons.md) |
| [x] | 3.4 | Draft → send batch, identification code, pricing, void / invitation / cancel, fulfilment slice statuses, **choice selections**, and **order comments**. `No` ingredient removals wait for recipe components in 6.5 | [orders](product/orders.md), [operational-reasons](product/operational-reasons.md) |
| [x] | 3.5 | Business tax rates; **record** cash and card on staff tabs; tips on digital recorded methods; **no** Stripe Connect yet | [payments-and-tax](product/payments-and-tax.md) |
| [x] | 3.6 | **Dine-in staff POS path only** (open → order → bill → pay → close), including **choice selections** and **order comments**; staff POS pay screen with **split arrangement** (equal / by amount / by lines); **each order records its main-good and add-on prices at add time, and each add-on is taxed at its own category at settlement**; **a zero-owed bill closes with no payment** | [order-flow](product/order-flow.md), [orders](product/orders.md), [sales-points-and-instances](product/sales-points-and-instances.md), [payments-and-tax](product/payments-and-tax.md) |
| [ ] | 3.7 | Bill and receipt content + numbering; Review QR (review flow arrives in 8.4); reprint / replacement rules | [receipts-and-bills](product/receipts-and-bills.md) |
| [ ] | 3.8 | Auto-open daily on first send; close day; export can wait; **daily totals and buckets read recorded Payments** (tips, payment methods, recorded tax) **instead of the legacy per-order allocation** | [sales-reports](product/sales-reports.md), [payments-and-tax](product/payments-and-tax.md) |
| [ ] | 3.9 | Audit the controlled acts this phase introduces (the existing Void/Invitation path already writes through the Phase 0 rail) | [audit-trail](product/audit-trail.md), [operational-reasons](product/operational-reasons.md) |
| [ ] | 3.10 | Live POS / fulfilment / stale-action rejects for this loop | [realtime-and-concurrency](product/realtime-and-concurrency.md), [ADR-0006](adr/0006-realtime-transport-and-concurrency.md) |
| [ ] | 3.11 | Complete go-live for dine-in (on-menu good + served sales point); public discovery can wait | [business](product/business.md) |

**Exit criteria:** Owner/admin can go live for dine-in, run a full table sitting with cash (and recorded card), issue a receipt, and close the daily sales report.

**Deferrals from the Phase 3.5 spec (#401):** the refund flow (request, manager decision, reversal — §3.9 of payments-and-tax) and recording the Crypto / Other catalogue branches are in **5.1**'s slice. The split *arrangement* UI (equal / by amount / by lines) and the staff POS pay screen are in **3.6**'s slice. Gift card tender stays on **8.2**. Stripe Connect and provider capture stay on **5.1**.

**Also deferred from the #401 review:** recording each order's main-good and add-on prices at add time (orders §3.5) and taxing each add-on at its own category at settlement (payments-and-tax §3.10) — 3.5 taxed the whole net price at the main good's rate — are in **3.6**'s slice, as is closing a zero-owed bill (e.g. invitation-only) with no payment. The legacy `closeOrders` path gained tax stamping from 3.5 so no settled sale lacks recorded tax (#405 integration criterion); **3.8**'s slice re-points the daily report at Payment records and **5.4**'s slice writes Payments on self-channels and removes the legacy path (#401 Decision 2).

---

## Phase 4 — Floor map and kitchen output

Make the same loop operable for floor staff and prep.

| done | Order | Slice | Docs to open |
| --- | --- | --- | --- |
| [ ] | 4.1 | Manage editor + Service POS map (list/grid fallback) | [floor-plans](product/floor-plans.md), [user-navigation](product/user-navigation.md) (Floor plans / POS destinations) |
| [ ] | 4.2 | Logical printers; prep-area main/sub screens; **handoff screen shell**; fulfilment gestures; print connector when paper is needed; optional **drawer kick** on bill payment/refund; per-staff **closing receipt printer override**. Courier status/retry and handover scan stay on 5.9/5.10 | [printers-and-screens](product/printers-and-screens.md), [ADR-0008](adr/0008-print-connector-path.md) |
| [ ] | 4.3 | Held batches, don’t-make, allergen flags, **choice selections and comments on prep** — only what prep surfaces need | [orders](product/orders.md), [order-flow](product/order-flow.md), [printers-and-screens](product/printers-and-screens.md) |
| [ ] | 4.4 | **Expo screen** and **handoff screen** as distinct kinds (same device allowed); mandatory ticket fields; per-slice **deadline and timer** (75% warning, 100% late); 5-minute audited **recall**; order source/channel on the ticket | [printers-and-screens](product/printers-and-screens.md), [orders](product/orders.md), [ADR-0015](adr/0015-expo-handoff-timers-and-recall.md), [realtime-and-concurrency](product/realtime-and-concurrency.md) |
| [ ] | 4.5 | **Richer routing** by item, category, subcategory, channel, packaging, and sales point, including multi-station routes; **service output setup** guide with recommendations and a printable checklist | [printers-and-screens](product/printers-and-screens.md), [business-goods](product/business-goods.md), [hardware](product/hardware.md) |

**Exit criteria:** staff can run service from a floor map; kitchen/bar can advance fulfilment without standing at the POS; expo coordinates the whole order and handoff records delivery; timers and recall work; when a receipt printer with a drawer is bound, a bill payment or refund kicks it, and a missing drawer never blocks the payment.

---

## Phase 5 — Self-service channels

Same platform, guest-initiated paths and Imperium-processed pay.

| done | Order | Slice | Docs to open |
| --- | --- | --- | --- |
| [ ] | 5.1 | Stripe Connect (venue merchant of record); self-channel capture; **refund flow** (request, manager decision, reversal with tax reversal) **against recorded and captured payments**; **Crypto / Other catalogue branches recorded** (Gift card tender stays on 8.2) | [payments-and-tax](product/payments-and-tax.md), [ADR-0005](adr/0005-stripe-connect-direction.md) |
| [ ] | 5.2 | Self-ordering enable; delivery enable + delivery method / partner shell (Owner/Admin) + radius / minimum / windows; all kiosks full digital. Third-party activation waits on an enabled catalogue provider; the catalogue console arrives in 10.5 | [business](product/business.md), [delivery-integrations](product/delivery-integrations.md), [payments-and-tax](product/payments-and-tax.md) |
| [ ] | 5.3 | Channel acceptance; reserved hold; virtual Delivery point; self-service instances; one batch and handover-pass creation | [sales-points-and-instances](product/sales-points-and-instances.md), [orders](product/orders.md) |
| [ ] | 5.4 | QR self-ordering, kiosk, delivery; guest basket; still-there / idle expiry; allergen pre-pay; to-go packaging; **choice selections** where offered (the `No` removal path arrives in 6.5 and applies here too); pay-to-commit creates one instance, batch, and pass; settlement writes **Payments** (never the legacy per-order allocation), and the **legacy `closeOrders` allocation path is removed** once re-pointed | [order-flow](product/order-flow.md), [orders](product/orders.md), [payments-and-tax](product/payments-and-tax.md) |
| [ ] | 5.5 | Self-channel age floors on the journey | [privacy](product/privacy.md), [order-flow](product/order-flow.md) |
| [ ] | 5.6 | Guest allergen display + menu filter (if not done in Phase 3) | [business-goods](product/business-goods.md), [order-flow](product/order-flow.md) |
| [ ] | 5.7 | Channel buckets (self-ordering, kiosk, delivery) | [sales-reports](product/sales-reports.md) |
| [ ] | 5.8 | Ordering-session isolation for baskets | [realtime-and-concurrency](product/realtime-and-concurrency.md), [order-flow](product/order-flow.md) |
| [ ] | 5.9 | Handover pass verification and handover QR on receipts; scan / code fallback; partial QR handover; whole-batch kiosk and delivery; audited manager override; receipt, email, and notification copy; reprint keeps the same pass | [receipts-and-bills](product/receipts-and-bills.md), [printers-and-screens](product/printers-and-screens.md), [order-flow](product/order-flow.md), [orders](product/orders.md), [sales-points-and-instances](product/sales-points-and-instances.md), [emails](product/emails.md), [notifications](product/notifications.md), [realtime-and-concurrency](product/realtime-and-concurrency.md), [audit-trail](product/audit-trail.md) |
| [ ] | 5.10 | Delivery provider gate: Own delivery; provider catalogue model and availability (console UI in 10.5); per-business connection; courier request at send; optional handover call; cancellation; retries; failure alerts; delivery-screen status/retry; no-handover close reconciliation; daily report status | [delivery-integrations](product/delivery-integrations.md), [ADR-0009](adr/0009-courier-provider-adapter.md), [order-flow](product/order-flow.md), [printers-and-screens](product/printers-and-screens.md), [realtime-and-concurrency](product/realtime-and-concurrency.md), [sales-reports](product/sales-reports.md), [notifications](product/notifications.md) |

**Exit criteria:** a guest can complete at least one of QR / kiosk / delivery pay-to-commit; the receipt carries the correct handover pass (QR for QR/kiosk, order reference for delivery); daily report shows channel buckets and delivery-integration status; staff can fulfil and hand over; a venue with no provider or no screen still completes delivery. The third-party provider path is verified with an internal test double; the catalogue console arrives in 10.5.

---

## Phase 6 — Supply, stock, and true menu cost

Close the loop from purchase → stock → recipe cost → variance.

| done | Order | Slice | Docs to open |
| --- | --- | --- | --- |
| [ ] | 6.1 | Vendor profile, in-use, contacts | [suppliers](product/suppliers.md) |
| [ ] | 6.2 | Units, price math, budget impact, allergens, par / minimum | [supplier-goods](product/supplier-goods.md) |
| [ ] | 6.3 | Request → receive; inventory increment; one-time purchases; edit-with-reason | [purchases](product/purchases.md), [inventories](product/inventories.md) (increment on receipt only) |
| [ ] | 6.4 | System count, physical counts, monthly resume/close, low/negative stock, variance/waste, Company transfers | [inventories](product/inventories.md), [operational-reasons](product/operational-reasons.md) (count re-edit) |
| [ ] | 6.5 | Recipe / combo components; **modifiable ingredient flags**; **`No` removals** with reduced cost, inventory, and theoretical usage; **derived cost and allergens**; replace any Phase 3 stubs; wire **stock-shortfall confirmation** (**Confirm sold out** / **Keep selling without this ingredient**) once inventory can detect shortfalls. | [business-goods](product/business-goods.md), [supplier-goods](product/supplier-goods.md), [orders](product/orders.md), [order-flow](product/order-flow.md), [inventories](product/inventories.md), [notifications](product/notifications.md), [ADR-0014](adr/0014-order-modifiers-and-inventory.md) |
| [ ] | 6.6 | Low-stock / negative-stock alerts to managers on duty (distinct from the 6.5 stock-shortfall confirmation) | [notifications](product/notifications.md), [inventories](product/inventories.md) |

**Exit criteria:** receiving a purchase moves stock; selling deducts stock net of `No` removals; a physical count closes a period; menu cost/allergens derive from supplier goods; theoretical usage reflects removed ingredients.

---

## Phase 7 — People, attendance, and cash responsibility

Workforce planning and the cash the person holds while on duty.

| done | Order | Slice | Docs to open |
| --- | --- | --- | --- |
| [ ] | 7.1 | Full membership: roles, status, contract, pay, vacation, HR docs, terminate / rehire | [employees](product/employees.md) |
| [ ] | 7.2 | Full capability catalogue + assignment UI; supervisor layer day-to-day | [access-and-permissions](product/access-and-permissions.md), [employees](product/employees.md) |
| [ ] | 7.3 | Daily schedule, overlap rules, copy/bulk, time-off, planned labour aggregates | [schedules](product/schedules.md) |
| [ ] | 7.4 | Attendance QR, late sign-in approval, staff sign-out and early sign-out approval, breaks, real-time edits, worked hours, overtime alerts | [time-control](product/time-control.md), [schedules](product/schedules.md), [staff-sessions](product/staff-sessions.md) |
| [ ] | 7.5 | Wallet, peer cash-in, house paid-in/out, cash-out approval, uncashed vs sign-out; manual drawer open; drawer kick on cash movements and cash-out approval | [employee-cash-out](product/employee-cash-out.md), [time-control](product/time-control.md) (sign-out blocker), [printers-and-screens](product/printers-and-screens.md) (drawer kick) |
| [ ] | 7.6 | Pay periods, earnings from closed attendance, tip pool, CSV release email | [payroll](product/payroll.md), [emails](product/emails.md), [time-control](product/time-control.md) |
| [ ] | 7.7 | Schedule-gated Business entry for employee and supervisor layers; prompt revocation of an open Business tab on eligibility loss (#275) once the live eligibility event lands | [user-navigation](product/user-navigation.md), [access-and-permissions](product/access-and-permissions.md), [schedules](product/schedules.md), [time-control](product/time-control.md), [realtime-and-concurrency](product/realtime-and-concurrency.md) |
| [ ] | 7.8 | Staff cash collected / cash-out status hooks on the daily | [sales-reports](product/sales-reports.md), [employee-cash-out](product/employee-cash-out.md) |

**Deferred from 1.11:** 7.1 owns hire-with-an-unknown-email creating a customer first, the full HR contract/pay/vacation/documents/national-ID fields, and the employee route transaction-handler refactor. 7.2 owns layer override, per-user capability storage, the full capability catalogue, assignment UI labels through i18n, and the manager-demotes-manager rule. 7.4 owns the shift-role/on-duty effective layer and full schedule gating with 7.7. 7.7 owns the multi-venue entry gate and removes the duplicated frontend/backend entry-window constants.

**Deferred from 1.6:** #275 tracks prompt, push-based eligibility revocation for an open Business tab. The 1.6 guard already moves a User to Customer with localized copy whenever eligibility data changes; until the live eligibility event lands, it revalidates the accessible-venue list on venue entry, window focus, reconnect, and a 60-second poll.

**Exit criteria:** scheduled staff can enter Business only in the entry window; scan in/out; cash-out before sign-out when required; manual drawer open is audited; when a receipt printer with a drawer is bound, cash movements and cash-out approval kick it; accountant CSV can be released.

---

## Phase 8 — Revenue extras

| done | Order | Slice | Docs to open |
| --- | --- | --- | --- |
| [ ] | 8.1 | Six types, subcategory scope, overlap rule, real-time apply on tab and basket | [promotions](product/promotions.md), [orders](product/orders.md), [order-flow](product/order-flow.md) |
| [ ] | 8.2 | Issue, redeem, ledger, expiry/forfeit, reporting buckets | [gift-cards](product/gift-cards.md), [ADR-0004](adr/0004-gift-card-liability-and-tax-at-redemption.md), [payments-and-tax](product/payments-and-tax.md), [receipts-and-bills](product/receipts-and-bills.md) |
| [ ] | 8.3 | Booking lifecycle, deposit, multi-table assign, seat → sales instance | [reservations](product/reservations.md), [sales-points-and-instances](product/sales-points-and-instances.md) |
| [ ] | 8.4 | Post-close reviews; Review QR and delivery invites (delivery invite only after a recorded handover); public aggregates; abuse queue hook | [ratings-and-comments](product/ratings-and-comments.md), [receipts-and-bills](product/receipts-and-bills.md), [emails](product/emails.md), [notifications](product/notifications.md) |
| [ ] | 8.5 | Gift-card and forfeiture buckets; reservation forfeit if applicable | [sales-reports](product/sales-reports.md), [gift-cards](product/gift-cards.md), [reservations](product/reservations.md) |

**Exit criteria:** each of promotions, gift cards, and reservations can complete one happy path in a live venue; reviews can be left after a closed sitting.

---

## Phase 9 — Management reporting

| done | Order | Slice | Docs to open |
| --- | --- | --- | --- |
| [ ] | 9.1 | Cost targets, waste thresholds, reporting-week start, KPI catalogue, **kitchen performance KPIs and the 80% KDS coverage gate** | [business-metrics](product/business-metrics.md) |
| [ ] | 9.2 | Weekly and monthly roll-ups, close rules, commission finalisation signal, export, **kitchen performance section behind the coverage gate** | [business-reports](product/business-reports.md), [business-metrics](product/business-metrics.md), [sales-reports](product/sales-reports.md) |
| [ ] | 9.3 | Report-ready events | [notifications](product/notifications.md), [business-reports](product/business-reports.md) |
| [ ] | 9.4 | Kitchen performance on the daily, weekly, and monthly reports: KDS coverage, kitchen ticket time, kitchen station time, late kitchen tickets, and the **not enough KDS interaction** state | [sales-reports](product/sales-reports.md), [business-reports](product/business-reports.md), [business-metrics](product/business-metrics.md) |

**Exit criteria:** managers can close a week and a month with figures that match the formulas in business-metrics; weekly close raises commission owed; kitchen performance appears only when KDS coverage is at least 80% and otherwise shows the not-enough-interaction state.

---

## Phase 10 — Platform commercial and console

| done | Order | Slice | Docs to open |
| --- | --- | --- | --- |
| [ ] | 10.1 | Plans, entitlements, Free rules, commission definition, freeze rules | [monetization](product/monetization.md) |
| [ ] | 10.2 | Subscription collection, weekly commission collection, dunning, invoices | [platform-billing](product/platform-billing.md), [monetization](product/monetization.md), [business-reports](product/business-reports.md) |
| [ ] | 10.3 | Plan quotas, retention classes, purge vs integrity | [data-retention](product/data-retention.md), [monetization](product/monetization.md) |
| [ ] | 10.4 | Full catalogue + Superadmin toggle semantics | [feature-flags](product/feature-flags.md), [superadmin](product/superadmin.md) |
| [ ] | 10.5 | Separate app/realm: Owners, plans, flags, delivery provider catalogue, impersonation, abuse queue, portfolio analytics | [superadmin](product/superadmin.md), [monetization](product/monetization.md), [feature-flags](product/feature-flags.md), [delivery-integrations](product/delivery-integrations.md), [ratings-and-comments](product/ratings-and-comments.md) (abuse queue), [audit-trail](product/audit-trail.md) |
| [ ] | 10.6 | Compose flag → plan → layer → capability everywhere entitlements matter | [access-and-permissions](product/access-and-permissions.md), [feature-flags](product/feature-flags.md), [monetization](product/monetization.md) |
| [ ] | 10.7 | Enforce plan venue caps on venue creation and downgrade (Free 1, Basic 2, Premium 5, Enterprise unlimited); business creation stays uncapped until this row lands | [monetization](product/monetization.md), [data-retention](product/data-retention.md), [business](product/business.md) |

**Exit criteria:** an Owner is on a plan; weekly commission can be collected or dunned; Superadmin can manage Owners and maintain the delivery provider catalogue without using venue Business mode; venue creation and downgrade refuse a portfolio that exceeds the plan's venue cap.

---

## Phase 11 — Staff collaboration and engagement polish

| done | Order | Slice | Docs to open |
| --- | --- | --- | --- |
| [ ] | 11.1 | Staff 1:1 and group threads; inbox surfacing | [conversations](product/conversations.md), [notifications](product/notifications.md) |
| [ ] | 11.2 | Engagement broadcasts (Promotion / Birthday / Event) gated by marketing consent + mute | [notifications](product/notifications.md), [privacy](product/privacy.md) |
| [ ] | 11.3 | Engagement and manager-to-customer one-shot; catalogue completeness | [emails](product/emails.md), [conversations](product/conversations.md), [privacy](product/privacy.md) |
| [ ] | 11.4 | Favorites and remaining customer-account edges | [users](product/users.md), [user-navigation](product/user-navigation.md) |
| [ ] | 11.5 | DSAR export / erasure flows to the committed floor; owns the account pending-deletion lifecycle, owned-Business resolution, reactivation, and grace window (the live account-deletion route is retired until this row) | [privacy](product/privacy.md), [data-retention](product/data-retention.md), [ADR-0003](adr/0003-soft-delete.md), [ADR-0016](adr/0016-deny-by-default-api-authorization.md) |

**Deferred from 1.11:** 11.1 owns staff conversations and the notification route-handler refactor, including the remaining notification catalogue. 11.2 owns marketing-consent UI and engagement broadcasts gated by consent and mute. 11.3 owns account-exists email localization and the rest of the email catalogue. 11.4 owns favorites, the remaining customer-account edges, and the duplicated customer profile-save flow. 11.5 owns the full account deletion lifecycle (pending deletion, grace window, owned-Business resolution, reactivation), DSAR export/erasure, and the birth-date age gates.

**Exit criteria:** staff can message in-venue; venues can broadcast only with consent; a customer can download or erase per privacy rules.

---

## Dependency sketch (why this order)

```text
Phase 0 rails + delivery platform (0.14–0.19: container-first dev env, production image/proxy, CI/CD + local deploy agent, simulated production)
    → users / privacy / staff-sessions / access / employees / navigation
        → business creation + Owner portfolio + Customer | Business switch
            → business-goods → sales points → orders → payments (record) → order-flow (dine-in)
                → receipts → daily sales report
                    → floor plans / printers / prep screens
                        → expo / handoff / timers / recall
                            → richer routing + service output setup
                                → Stripe + self channels + handover + delivery provider gate
                                    → suppliers → supplier-goods → purchases → inventories → recipe goods + `No` removals
                                        → schedules → time-control → cash-out (incl. drawer-kick events) → payroll
                                            → promotions / gift-cards / reservations / ratings
                                                → metrics → weekly/monthly reports + kitchen performance (KDS coverage gate)
                                                    → monetization → platform-billing → superadmin (incl. delivery catalogue)
                                                        → conversations / engagement / DSAR polish
```

Hard rule: **do not** implement monetization freezes, inventory variance, or Superadmin before the Phase 3 money loop works. Those subjects assume sales and tenancy already exist.

---
