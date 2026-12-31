# Backend — Restaurant POS API

Fastify + Mongoose REST API for the restaurant/bar management system. It owns all
business logic and persistence; the `frontend` workspace is a pure consumer of
these endpoints.

## How the three workspaces fit together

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
| Runtime | Node.js 26 (see root `.nvmrc`) |
| Language | TypeScript (strict, ESM, `.ts` imports via `tsx`) |
| HTTP framework | Fastify 5 |
| Validation / serialization | Zod 4 through `@fastify/type-provider-zod` |
| Database | MongoDB Atlas via Mongoose 9 |
| Auth | JWT access token + refresh cookie (`@fastify/jwt`, `@fastify/cookie`), bcrypt |
| Realtime | WebSockets (`@fastify/websocket`) for the signed-in live connection (notification push travels on it) |
| Files | `@fastify/multipart` + Cloudinary |
| Email | Nodemailer. Account one-time links and the sign-in email-change notice use the SMTP rail. |
| Tests | Vitest + `mongodb-memory-server` (in-memory replica set) |
| Shared contracts | `restaurant-pos-packages` (enums, interfaces, zod schemas) |

## Ports

| Value | Default | Source |
|-------|---------|--------|
| Backend HTTP | `4000` | `PORT` |
| Bind host | `127.0.0.1` (Docker: `0.0.0.0`) | `HOST` |
| Health check | `GET /health` → `{ "ok": true }` | — |
| API prefix | `/api/v1` | `src/routes/v1/index.ts` |

## How to run

Development is **container-first**: the Docker image owns the toolchain and
dependencies, and all project commands run inside the container. Do not run
`npm install`, tests or the dev server on the host.

Copy `.env.example` to `.env` at the repo root, then:

```sh
docker compose up --build  # build and start backend + frontend
docker compose down        # stop and remove
```

The server loads the root `.env` (resolved as `../../.env` from `src/server.ts`),
connects to Atlas, and listens on `http://localhost:4000`. Repo root is
bind-mounted for hot reload.

After dependency or Dockerfile changes, refresh the container-owned modules:

```sh
docker compose down -v
docker compose up --build
```

Run workspace commands in the container:

```sh
docker compose exec backend npm run test
docker compose exec backend npm run typecheck
docker compose run --rm backend npm run seed:dummy
```

There is no database container; the backend uses the shared Atlas database.
Tests use `mongodb-memory-server` and never touch Atlas. See
[ADR-0002](../docs/adr/0002-container-first-development-environment.md) and the
[environments runbook](../docs/operations/environments.md).

## Environment

All variables live in the **root `.env`** (never commit secrets; no `.env` is
baked into images). Key groups:

- **Core**: `NODE_ENV`, `PORT`, `HOST`
- **Database (required)**: `MONGODB_URI` (Atlas)
- **Auth (required)**: `JWT_SECRET`, `REFRESH_SECRET` (dev fallbacks exist)
- **CORS**: `CORS_ORIGINS` (comma-separated browser origins)
- **Cloudinary (required for uploads)**: `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
- **Email**: One SMTP rail (`SMTP_HOST`, `SMTP_PORT`, optional `SMTP_USER` and `SMTP_PASS`, `SMTP_FROM`) sends account one-time links and the sign-in email-change notice as well as operational mail. The platform from-address is `SMTP_FROM` when set, otherwise the SMTP user, otherwise the provider's local fallback. The Gmail account pair (`EMAIL_USER`, `EMAIL_PASSWORD`) is retired. `COMMUNICATIONS_EMAIL_ENABLED=false` skips operational email and does not stop account mail.
- **Communications toggles**: `COMMUNICATIONS_EMAIL_ENABLED`, `COMMUNICATIONS_INAPP_ENABLED`, `COMMUNICATIONS_INAPP_LIVE_ENABLED`
- **Frontend link targets**: `APP_BASE_URL` / `PUBLIC_APP_URL` / `FRONTEND_URL`, `BASE_URL`
- **Sentry (optional)**: `SENTRY_DSN` enables error monitoring; `SENTRY_ENVIRONMENT` (default `NODE_ENV`) and `SENTRY_RELEASE` (default `restaurant-pos-backend@<package version>`) tag events. Without a DSN the SDK is not initialized and makes no network calls; it is also never initialized under Vitest or `NODE_ENV=test`. Only unexpected failures reported by the global problem-details handler (`>= 500`) are sent.

`src/server.ts` fails fast if `JWT_SECRET` or `REFRESH_SECRET` is missing.

## Scripts

| Command | What it does |
|---------|--------------|
| `npm run dev --workspace backend` | Watch-mode dev server (`tsx watch`); run in container via `docker compose exec backend ...` |
| `npm run start --workspace backend` | Run once without watch |
| `npm run seed:dummy --workspace backend` | Wipe DB and import `dummyData/*.json` |
| `npm run typecheck --workspace backend` | `tsc --noEmit` |
| `npm run test --workspace backend` | Run all Vitest tests |
| `npm run test:watch --workspace backend` | Vitest watch mode |
| `npm run test:coverage --workspace backend` | Vitest with V8 coverage |
| `npm run test:routes --workspace backend` | Run only `tests/routes` |

Tests boot `buildApp({ skipDb: true })` and use a `MongoMemoryReplSet`, so they
never touch Atlas. Run them from `backend/` (or via root `npm test`).

## Architecture

```
src/
├── server.ts            # buildApp(): plugins, zod compilers, error handler, routes, DB, listen
├── routes/v1/           # one Fastify plugin per resource, mounted under /api/v1
├── models/              # Mongoose schemas (business, user, employee, order, auditEntry, ...)
├── auth/                # JWT session issue/refresh, email confirmation, password reset
├── errors/              # AppError helpers + RFC 9457 application/problem+json handler
├── communications/      # notifications: channels, providers, dispatch, live WS bridge
├── orders/              # order lifecycle (create draft, send batch, close, cancel, billing, manual discount)
├── audit/               # append-only audit entry write (internal API, no route)
├── db/connectDb.ts      # idempotent mongoose connection (dbName: "pos")
├── config/cors.ts       # CORS origin policy
└── <domain>/            # business logic per domain (inventories, salesInstances, purchases, ...)
```

Conventions:

- **Zod is the single boundary validator.** Route bodies use strict DTO schemas
  from `restaurant-pos-packages/schemas/*`; the same schemas compile to Fastify
  validators and serializers.
- **Errors are `AppError`s** thrown from handlers; the global handler serializes
  them as RFC 9457 problem details.
- **Shared contracts** are imported by package name
  (`restaurant-pos-packages/schemas/auth`), never by relative `../packages`
  paths — resolved through the workspace symlink.
- **Feature flags are platform-defined shared data with no backend wrapper.**
  `restaurant-pos-packages/featureFlags` exports the thirteen stage-1 flags, the
  `on`/`off` state type, the optional platform-wide/per-Owner scope shape, and
  the pure effective-flag resolver plus boolean helper. This slice adds no
  collection, seed, migration, route, client DTO, console, audit entry,
  notification, plan/layer composition, or per-venue/per-user scope, and no
  existing product route, job, service, or screen is flag-gated yet.
- **Operational reasons are platform-defined shared data.**
  `restaurant-pos-packages/operationalReasons` exports the seven closed
  catalogues and the one selection resolver. Every reason-bearing route
  resolves its selection there; there is no database collection, seed,
  migration, editor, or HTTP catalogue CRUD.
- **Domain modules** (`orders/`, `inventories/`, ...) hold business logic;
  routes stay thin.
- **Audit entries are append-only ledger records** written through
  `audit/appendAuditEntry.ts`. The `AuditEntry` model carries no soft-delete
  marker, is not in the soft-delete backfill set, and has no HTTP route, read
  API, or client DTO. The store only inserts.

### API resources

Mounted under `/api/v1`: `auth`, `business`, venue-scoped `subcategories`,
venue-scoped `goods`, venue-scoped `choice-groups`, venue-scoped
`sales-points` (manager+ list, create, edit, QR reissue, soft-delete, and
reactivate of served points, plus an on-duty `sales-points/pos` served-open
list with derived availability),
`orders` (the draft lifecycle: `POST /orders` creates one draft order on an
open tab — one main good plus add-ons, choice selections and a kitchen
comment — that moves no stock and sits in no batch; `PATCH /orders/:orderId`
edits a draft's line; `DELETE /orders/:orderId` hard-deletes a draft or, for a
sent order, runs the manager-gated cancel with stock restore; plus
`PATCH /orders/:orderId/manual-discount`: manager, admin, or Owner percentage
discount on one open order; body `applyManualDiscountBodySchema`; audit act
`order.manualDiscount`. `PATCH /orders/:orderId/void` and
`PATCH /orders/:orderId/invitation`: manager, admin, or Owner marks one sent
open or paid order void or invitation; body `voidOrInvitationBodySchema`; the
line stays on the bill, uncharged, with its kitchen comment; a paid line
reverses its paid posting; the daily report keeps the value broken down by
reason code and stock is not restored. A closed work day refuses the change
until reopen; a reopened day sets the bill and report edited flags. The act
response and a manager read include the reason; other callers do not. Audit
acts `order.voided` and `order.invited`),
`batches` (`POST /batches` sends a chosen set of draft orders from one tab as
one batch: the server issues the identification code, creates the batch with
one `Sent` fulfilment slice, moves stock exactly once, and marks the orders
`Sent` with the matched price and cost frozen; body `sendBatchBodySchema`.
`POST /batches/:batchId/advance` moves that slice one step forward
`Sent → Preparing → Ready → Delivered`; body `advanceFulfilmentBodySchema`
names the next step as `to` and rejects a client-supplied `fulfilmentStatus`.
A step that is not the next status is a conflict),
`salesInstances` (on-duty staff-tab open sets the responsible
employee; a patch route changes an open tab's guest count and client name;
request / accept / decline / cancel handover commands move tab responsibility),
`suppliers`, `supplierGoods`, `inventories`,
`purchases`, `employees`, `schedules`, `users`, `promotions`,
`dailySalesReports`, `reservations`, `ratings`, `notifications` (REST + live
WS), `printers`, `weeklyBusinessReport`, `monthlyBusinessReport`.

## Dummy data

`dummyData/` holds one JSON array per collection (EJSON format). `seed:dummy`
clears all collections (reverse dependency order) then upserts by `_id` with
model validation on. Use it to reset a dev database.

## More

- Workspace layout and cross-workspace commands: [`README.md`](../README.md)
- Development, CI/CD and simulated production runbook: [`docs/operations/environments.md`](../docs/operations/environments.md)
- Domain vocabulary: [`GLOSSARY.md`](../GLOSSARY.md)
- Architecture decisions: [`docs/adr/`](../docs/adr/)
