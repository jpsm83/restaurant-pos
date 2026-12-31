# Frontend — Restaurant POS SPA

React 19 + Vite single-page app. It renders the public marketing pages and the
two authenticated surfaces (Customer and Business) and talks to the `backend`
API. There is no server-side rendering.

## How the npm workspaces fit together

This repo is one npm workspace rooted at `/` — `backend/`, `frontend/`, and
`packages/` (`restaurant-pos-packages`). Install once at the root
(`npm install`); there is a single `package-lock.json`.

```
frontend (:5173) --/api proxy--> backend (:4000) --> MongoDB Atlas
         \                              /
          \_ restaurant-pos-packages __/
          enums · interfaces · zod schemas
```

- Both apps import shared contracts from `restaurant-pos-packages` **by package
  name** (never a relative `../packages` path); the workspace symlink resolves
  them.
- The shared **zod schemas are the request contract**: backend routes validate
  with them and frontend forms validate the same fields — one definition.
- In dev the frontend calls same-origin `/api`; Vite proxies it to the backend
  (`:4000`), so there is no CORS and the refresh cookie stays same-origin.
- Both load the **same root `.env`**; container-first development runs both
  services from one shared image against the shared Atlas database.
- Ports: backend `4000`, frontend `5173`; there is no database container.
  See [ADR-0002](../docs/adr/0002-container-first-development-environment.md).

## Tech stack

| Concern | Choice |
|---------|--------|
| Runtime / language | React 19 + TypeScript (strict, ESM) |
| Build / dev server | Vite 8 |
| Routing | React Router 7 (`src/appRoutes.tsx`) |
| Server state | TanStack Query 5 (`src/services/queryClient.ts`) |
| HTTP | Axios instance with Bearer + cookie interceptors (`src/services/http.ts`) |
| Forms | React Hook Form + `@hookform/resolvers` (zod) |
| Styling | Tailwind CSS 4 + shadcn/ui (`radix-nova`, lucide icons) |
| Tables | TanStack Table 9 (`src/features/advancedTable`) |
| i18n | i18next + react-i18next (`en`, `es`) |
| Maps | Leaflet / react-leaflet |
| Toasts | Sonner |
| Tests | Vitest + Testing Library (jsdom) |
| Shared contracts | `restaurant-pos-packages` (interfaces, zod schemas) |

## Ports

| Value | Default | Source |
|-------|---------|--------|
| Vite dev server | `5173` | `vite.config.ts` |
| API proxy | `/api` → `http://localhost:4000` | `VITE_PROXY_API_TARGET` |
| Direct API base | empty in dev (use proxy) | `VITE_API_BASE_URL` |

In dev the browser calls same-origin `/api/...`; Vite proxies it to the backend,
so CORS and the refresh cookie stay same-origin.

## How to run

Development is **container-first**: the Docker image owns the toolchain and
dependencies, and all project commands run inside the container. Do not run
`npm install`, tests or the dev server on the host.

Copy `.env.example` to `.env` at the repo root, then:

```sh
docker compose up --build  # build and start backend + frontend
docker compose down        # stop and remove
```

Open `http://localhost:5173`. The backend must be running for API-backed pages.
Frontend is published on `5173`; `VITE_PROXY_API_TARGET` is overridden to
`http://backend:4000` via the compose network.

After dependency or Dockerfile changes, refresh the container-owned modules:

```sh
docker compose down -v
docker compose up --build
```

Run workspace commands in the container:

```sh
docker compose exec frontend npm run test
docker compose exec frontend npm run typecheck
docker compose exec frontend npm run lint
```

There is no database container; the stack uses the shared Atlas database. See
[ADR-0002](../docs/adr/0002-container-first-development-environment.md) and the
[environments runbook](../docs/operations/environments.md).

## Environment

Vite loads env from the **repo root** (`envDir: ".."`), so all variables live in
the root `.env`:

- `VITE_API_BASE_URL` — API base; leave empty in dev to use the proxy.
- `VITE_PROXY_API_TARGET` — dev proxy target (default `http://localhost:4000`).
- `VITE_SENTRY_DSN` — optional; enables error monitoring outside test mode.
- `VITE_SENTRY_ENVIRONMENT` — optional environment tag (defaults to the Vite mode).
- `VITE_SENTRY_RELEASE` — optional release tag (defaults to `restaurant-pos-frontend@<package version>`).
- `SENTRY_AUTH_TOKEN` — optional build-time token for local source-map upload; it is never exposed to the browser.

Without `VITE_SENTRY_DSN` the SDK is not initialized and makes no network calls,
and it is never initialized under Vitest. Only unexpected render/global errors
are reported; handled API `4xx` failures are not.

Only `VITE_`-prefixed variables are exposed to client code.

### Google sign-in

- `VITE_GOOGLE_CLIENT_ID` must be the same OAuth Web client ID as the backend
  `GOOGLE_CLIENT_ID`; a mismatch makes the backend reject every token.
- Add **every** frontend origin that renders the Google button to the client's
  **Authorized JavaScript origins** (scheme + host + port, no path). For local
  development that means `http://localhost`, `http://localhost:5173`, and, when
  used, `http://127.0.0.1` / `http://127.0.0.1:5173`; add each deployed origin
  the same way. Google requires the portless localhost entry even when the dev
  server uses a port. A missing origin returns `403 origin is not allowed`. This
  is an OAuth-console action, not an application setting.
- Google Identity Services needs `Cross-Origin-Opener-Policy:
  same-origin-allow-popups` so its popup can keep the opener for `postMessage`.
  Vite sets it for `dev` and `preview`, and the committed
  `frontend/public/_headers` artifact carries it into `dist/_headers` on every
  build. The production static host must honor that committed file (or an
  equivalent host rule) and send the same header on the HTML response.
- **Operational owner:** the deployment operator who owns the frontend hosting
  account. When the host is external and does not read `_headers` files, that
  operator must add the equivalent `Cross-Origin-Opener-Policy:
  same-origin-allow-popups` response header in the host's configuration before
  release; the committed artifact alone is not enough.
- The Google button is driven by `GET /api/v1/auth/config`. When the backend has
  no Google verifier (no client id configured) the endpoint reports
  `googleSignInEnabled: false` and the button stays hidden, so both auth methods
  always match the server's capabilities.

## Scripts

Run these inside the container, e.g. `docker compose exec frontend npm run test`.

| Command | What it does |
|---------|--------------|
| `npm run dev --workspace frontend` | Vite dev server with HMR |
| `npm run build --workspace frontend` | `tsc -b` then `vite build` → `dist/` |
| `npm run preview --workspace frontend` | Serve the production build locally |
| `npm run typecheck --workspace frontend` | `tsc -b` (project references) |
| `npm run check:styles --workspace frontend` | Style guard: raw colours and arbitrary values |
| `npm run check:i18n --workspace frontend` | i18n guard: locale parity, used keys, and hardcoded copy |
| `npm run lint --workspace frontend` | ESLint, the style guard, and the i18n guard |
| `npm run test --workspace frontend` | Vitest run (jsdom) |

Styling rules and the allowlist live in
[`docs/conventions/styling.md`](../docs/conventions/styling.md). The i18n guard,
locale authoring rules, formatting seam, and localized error seams live in
[`docs/conventions/i18n.md`](../docs/conventions/i18n.md).

## Architecture

```
src/
├── main.tsx             # Providers: QueryClient → AuthProvider → ErrorBoundary → BrowserRouter
├── App.tsx              # High-level app map
├── appRoutes.tsx        # Route tree; shells + guards; all pages lazy-loaded
├── routes/              # AuthRouteGuards, EmployeeRedirects, canonicalPaths (session-derived URLs)
├── layouts/             # PublicLayout, BusinessLayout, CustomerLayout, CustomerAccountLayout, RecoveryLayout
├── pages/               # Route screens (business/, customer/, marketing/)
├── components/          # Shared UI (Navbar, ActorSidebar, ErrorBoundary, components/ui shadcn)
├── features/            # Self-contained features (advancedTable)
├── services/            # http (axios), queryClient, queryKeys, per-domain services
├── auth/                # api (token singleton), AuthContext store, redirects, types
├── i18n/                # i18next setup + locales/en, locales/es
└── test/                # Vitest setup (jest-dom, jsdom polyfills) + i18n test utils
```

Conventions:

- **Path alias `@/` → `src/`** everywhere.
- **Server state via React Query.** UI uses query/mutation hooks that wrap async
  functions calling the `http` axios instance. `queryClient` is provided
  *outside* `AuthProvider` so cached data survives auth transitions.
- **Auth:** the access token lives in the `auth/api.ts` module singleton (not
  Context); `http` reads it per request. The refresh token is an HttpOnly cookie
  sent with `withCredentials: true`. `AuthProvider` exposes session state.
  `status: "loading"` means the session is still being bootstrapped/restored, and
  route guards render the pending shell while it is true. Interactive form
  submits therefore use local loading state and only change the global session on
  success; dispatching `AUTH_LOADING` on a sign-in attempt would unmount and
  remount the form (a visible flicker) when it fails. `state.error` is for
  session-level/bootstrap failures, not form validation.
- **Routing:** self-service routes (`/dashboard`, `/account/*`, `/favorites`,
  `/mode`) carry no user id; the signed-in User comes from the session. Venues
  use `/business/:businessId`. `/profile` and `/employee/*` are compatibility
  redirects. Legacy `/:userId/...` URLs with a valid ObjectId redirect; unknown
  shapes 404 (ADR-0013). Guards live in `routes/AuthRouteGuards.tsx`. Pages are
  `React.lazy`-loaded behind a Suspense shell; unknown URLs render `NotFoundPage`.
- **Internationalization:** user-facing copy goes through `react-i18next`, never
  hardcoded. The singleton in `src/i18n/i18n.ts` is imported once from
  `main.tsx`; locale JSON lives under `src/i18n/locales/<en|es>/<namespace>.json`
  and is discovered with `import.meta.glob`. The chosen language persists under
  `restaurant_pos_i18n_lng` and falls back to the browser language, then English.
  See [i18n conventions](../docs/conventions/i18n.md).
- **UI primitives** are shadcn/ui components generated with the `radix-nova`
  style (`components.json`), aliased to `@/components/ui`.

## Testing

Vitest runs in a `jsdom` environment with `src/test/setup.ts` (jest-dom matchers
plus Radix-required DOM polyfills). Tests live in `__tests__/` next to the code
they cover. Auth tests use `MemoryRouter` with the exported `AppRoutes`.
