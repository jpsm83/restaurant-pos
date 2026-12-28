# Communications and Notifications (Backend)

This is the single source of truth for backend communications/notifications documentation.

It consolidates architecture, API contracts, WebSocket contracts, runbook operations, index/migration guidance, and performance baseline notes.

## Scope and boundaries

- Module scope: backend communications pipeline and notifications routes.
- REST base path: `/api/v1/notifications`
- WebSocket path: `/api/v1/notifications/live`
- Source of truth: persisted in-app notification (live push is best-effort acceleration).
- The same WebSocket is the signed-in browser's live connection; notification push is one event on that rail.

## Core architecture

### 1) Orchestration entrypoint

- `dispatchEvent` is the domain communications entrypoint.
- Domain modules call `dispatchEvent(eventName, payload, options)`.
- Orchestration resolves:
  - message templates,
  - recipients,
  - channels,
  - feature flags, idempotency, and fire-and-forget behavior.

### 2) Channel boundaries

- `email` channel:
  - One SMTP rail. The separate Gmail account sender is retired.
  - One recipient per send, with a plain part and a rich part, from the platform address. Account mail uses the platform display name `POS`. Venue-initiated mail (order confirmed, captured receipt copy, forwarded bill/receipt copy, reservation pending, reservation decided, business profile updated) uses the Business trade name when that Business has one, and `POS` when it does not. The send still proceeds when the trade name is missing. No reply-to address is set.
  - A transient SMTP failure is retried. A permanent failure, or missing or invalid platform mail configuration, fails once.
  - The channel returns a success or failure result.
  - Outside production, `AUTH_EMAIL_DEV_SINK_ENABLED=true` accepts the message, logs a local preview, and returns success without SMTP. Production ignores that switch.
  - Account one-time-link mail calls this channel directly: sign-in verification, verification resend, password reset (including the existing business sign-in), sign-in email-change confirmation to the new address, business email verification, and soft-deleted reactivation. `COMMUNICATIONS_EMAIL_ENABLED=false` does not skip those sends. A failed send clears the pending link in the account module and the request returns its existing server error. A sink success keeps the link. The notice to the previous sign-in address is a best-effort send on this same channel after the change is stored, to that one old address, and a failed notice leaves the change in place. The operational-email switch does not skip it.
- `inApp` channel:
  - Delegates to `notificationService.createAndDeliver(...)`.
  - Persists notification and fans out inbox refs in `User.notifications`.
  - Emits persisted-notification live event.
- `liveInApp` channel:
  - Pushes normalized payload to connected recipient sockets.
  - Never replaces persisted inbox delivery.

### 3) Service and repository boundaries

- Shared create path: `notificationService.createAndDeliver(...)`
  - used by both manual `POST /notifications` and domain-triggered flows.
- Persistence path: `notificationRepository.createAndFanoutResolved(...)`
  - persistence/fanout focused.

### 4) Live bridge ownership

- `liveBridge` subscribes to persisted-notification events.
- The bridge unsubscribes its EventEmitter listener on Fastify `onClose` to avoid listener buildup across repeated app lifecycles (tests/dev restarts).
- Live route (`notificationsLive.ts`) only handles connection/auth/registry.
- Bridge/channel handle push orchestration.

## Event catalog (domain-triggered)

- `ORDER_CONFIRMED`
- `CUSTOMER_DOCUMENT_COPY`
- `RESERVATION_PENDING`
- `RESERVATION_DECIDED`
- `LOW_STOCK_ALERT`
- `MONTHLY_REPORT_READY`
- `WEEKLY_REPORT_READY`
- `BUSINESS_PROFILE_UPDATED`
- `TAB_HANDOVER_REQUESTED`
- `TAB_HANDOVER_DECIDED`
- `ORDERS_TAKEN_FROM_TAB`

### `CUSTOMER_DOCUMENT_COPY` (frozen customer bill/receipt email copy)

- **Trigger:** receipt issuance inside settlement when the open staff tab carries a captured customer receipt email (only after that transaction commits), or a manager-and-above forward of an issued paid bill or receipt through `POST /api/v1/salesInstances/:salesInstanceId/forward` (after the forward audit entry is appended).
- **Recipients:** the single captured or manager-chosen customer email. An active User match is resolved server-side only for language preference; no match signal is returned. Forwarding keeps the same number and body, marks the email as a forwarded copy, and never edits the snapshot or creates a replacement.
- **Channels:** email only, with the platform/venue sending name and both rich and plain parts rendering the full frozen document body (the separate Review us block only on receipts).
- **Failure semantics:** best-effort and fire-and-forget after commit; email failure never blocks or rolls back settlement, close, payment success, the forward audit entry, or the forward response.

### `BUSINESS_PROFILE_UPDATED` (business profile saved)

- **Trigger:** successful `PATCH /api/v1/business/:businessId` in `backend/src/routes/v1/business.ts` after `findByIdAndUpdate`, only when the computed `$set` object has at least one changed path (no dispatch on no-op updates). Typical web entry: tenant **`BusinessProfileSettingsPage`** (**`/business/:businessId/settings/profile`**).
- **Payload:** typed in `backend/src/communications/types.ts` (`businessId`, `actor` classified from the caller's effective access at the venue — ownership, manager/admin layer, or lower — flattened `changedFields` + count, `occurredAt`, optional `context` with correlation/operation id and request metadata).
- **Correlation / idempotency:** route forwards `X-Correlation-Id` and the accepted `Idempotency-Key` (or legacy `X-Idempotency-Key`) into `dispatchEvent` options so repeated saves can dedupe within `COMMUNICATIONS_IDEMPOTENCY_WINDOW_MS`. The HTTP attempt rail still owns completed-request replay; this window is a separate side-effect guard.
- **Recipients:** management employees resolved via `resolveManagersByPolicy`. Default policy for this event is **`allManagers`**; override with env `BUSINESS_PROFILE_UPDATED_MANAGER_POLICY` (`onDutyManagers` | `allManagers`), consistent with other events.
- **Channels:** in-app notification to manager `employeeIds` (persisted path); one email per resolved manager address when the email channel is enabled. One manager's delivery failure does not cancel the others. The event's email result fails when any of those sends fail, and its sent count is how many succeeded. Copy is built by `templates/businessProfileUpdatedTemplate.ts` (sensitive field paths are not echoed verbatim in message text).
- **Failure semantics:** route uses `fireAndForget: true` and a local `.catch` log so **HTTP 200 profile save is not blocked** by communications failures.

### `TAB_HANDOVER_REQUESTED` / `TAB_HANDOVER_DECIDED` (staff-tab responsibility handover)

- **Trigger:** the tab-handover request / accept / decline / cancel routes in `backend/src/routes/v1/salesInstances.ts`.
- **Recipients:** `TAB_HANDOVER_REQUESTED` goes to the tab's current responsible employee (`employeeUserIds`); `TAB_HANDOVER_DECIDED` goes to the requesting employee, with `outcome` `accepted | declined | cancelled`.
- **Channels:** in-app only, `Info`, once per request/decision. No email.
- **Content:** `notifications.templates.tabHandoverRequested` (`requesterName`, `tabLabel`, `salesInstanceId`) and `notifications.templates.tabHandoverDecided` (`tabLabel`, `outcome`, `salesInstanceId`).

### `ORDERS_TAKEN_FROM_TAB` (receiver-pull order transfer)

- **Trigger:** the receiver-pull transfer route (`POST /api/v1/salesInstances/:salesInstanceId/transferOrders`) in `backend/src/routes/v1/salesInstances.ts`, dispatched after the move commits.
- **Recipients:** the source tab's responsible employee (`employeeUserIds`). Pulls between the actor's own tabs raise no notification.
- **Channels:** in-app only, `Info`, once per successful pull. No email.
- **Content:** `notifications.templates.ordersTakenFromTab` (`receiverName`, `tabLabel`, `salesInstanceId`).

## Reliability model

- Durability first:
  - in-app persistence is the delivery source of truth.
- Live push:
  - best-effort acceleration for online recipients.
- Fire-and-forget:
  - default for non-blocking business flows.
- Idempotency:
  - process-local in-memory dispatch window.
  - multi-instance duplicate suppression is not guaranteed yet.

Future-ready interface (not implemented yet):

- `isDuplicate(key, windowMs): Promise<boolean>`
- `markDispatched(key, atMs): Promise<void>`

## Observability and metrics

Recorded counters include:

- `dispatchAttemptsByEvent`
- `dispatchSuccessByEvent`
- `dispatchFailureByEvent`
- `channelSuccessByEvent`
- `channelFailureByEvent`
- `live.pushedEvents`
- `live.deliveredSockets`
- `live.droppedPushes`
- `live.droppedPushesByReason`
- `live.authFailures`
- `live.authFailuresByReason`

Initial threshold guidance:

- live auth failures: `> 20` in 5 minutes
- socket send failure drops: `> 10` in 5 minutes
- dropped/pushed ratio: `> 0.30` for 10 minutes

## REST API contract

### `GET /api/v1/notifications`

List all notifications.

Query params:

- `page` (optional, integer >= 1, default `1`)
- `limit` (optional, integer `1..100`, default `20`)
- `includeRecipients` (optional, `true|false`, default `false`)

Response:

- `200` with `Notification[]` (including `[]` for empty)

### `POST /api/v1/notifications`

Create notification + fanout + live best-effort push.

Required:

- `notificationType`
- `message`
- `businessId`
- exactly one recipient mode:
  - `employeesRecipientsIds`, or
  - `customersRecipientsIds`

Response:

- `201` with `{ "message": "Notification message created and sent" }`

Common errors:

- `400` invalid/missing data
- `404` business not found
- `500` create failed

### `GET /api/v1/notifications/:notificationId`

- `200` notification
- `400` invalid id
- `404` not found

### `PATCH /api/v1/notifications/:notificationId`

Update fields/recipients.

Rules:

- exactly one recipient mode (`employeesRecipientsIds` xor `customersRecipientsIds`)
- recipient list cannot be empty

Response:

- `200` with `{ "message": "Notification and recipients updated successfully" }`

### `DELETE /api/v1/notifications/:notificationId`

Delete notification and recipient inbox references.

Response:

- `200` with `{ "message": "Notification deleted successfully" }`

### `GET /api/v1/notifications/business/:businessId`

Business-scoped list with same pagination/query rules.

Response:

- `200` with `Notification[]` (including empty list)
- `400` invalid business id

### `GET /api/v1/notifications/inbox`

The signed-in caller's own inbox. The recipient is always derived from the
authenticated User session; the route accepts no User id. Only visible entries
are returned: per-person hidden entries and soft-deleted notification records
are omitted from both the list and the unread count.

Query params:

- `page` (optional, integer >= 1, default `1`)
- `limit` (optional, integer `1..100`, default `20`)

Response:

- `200` with `{ items, unreadCount, page, limit, hasMore }`; each item carries
  `notificationId`, `businessId`, `notificationType`, `message`, `createdAt`,
  and `read`
- `401` without a live User session
- `400` for malformed pagination; out-of-range values are clamped to the
  documented bounds

### `PATCH /api/v1/notifications/inbox/:notificationId/read`

Marks the caller's own entry read. Idempotent; an already-read entry succeeds
without changing anything. The recipient comes from the session, never the
request.

Response:

- `200` with `{ notificationId, read: true }`
- `401` without a live User session
- `404` when the entry is not in the caller's inbox

### `PATCH /api/v1/notifications/inbox/read-all`

Marks every visible entry read for the caller. Hidden entries, soft-deleted
notification records, and other people's entries are untouched. Idempotent.

Response:

- `200` with `{ unreadCount: 0 }`
- `401` without a live User session

### `DELETE /api/v1/notifications/inbox/:notificationId`

Hides the caller's own entry by setting both `deletedFlag` and `readFlag`. The
`Notification` record is preserved, and other recipients keep their entry.
Idempotent; an already-hidden entry succeeds without changing anything.

Response:

- `200` with `{ notificationId, hidden: true }`
- `401` without a live User session
- `404` when the entry is not in the caller's inbox

## WebSocket contract

Endpoint:

- `GET /api/v1/notifications/live`

Auth methods:

- `Authorization: Bearer <token>` (preferred)
- `?access_token=<token>` query fallback

Auth failure close behavior:

- missing token -> `1008 Unauthorized`
- invalid or revoked token -> `1008 Unauthorized`

A signed-in user session and a signed-in tenant (business) session both connect. `COMMUNICATIONS_INAPP_LIVE_ENABLED=false` still accepts the upgrade; it only skips `notification.created` push.

### Connection ack event

```json
{
  "type": "live.connected",
  "data": {
    "accountId": "..."
  }
}
```

### Notification event

```json
{
  "type": "notification.created",
  "data": {
    "notificationId": "...",
    "businessId": "...",
    "message": "...",
    "notificationType": "...",
    "correlationId": "..."
  }
}
```

Contract evolution policy:

- additive changes: optional fields only
- breaking changes: introduce versioning (`schemaVersion` and/or versioned event name)
- keep old contract version active during migration window

## Operations runbook

### Local setup

```bash
npm --prefix backend install
npm --prefix backend run dev
```

### Validation commands

```bash
# full backend suite
npm --prefix backend test

# focused notifications/communications regression
npm --prefix backend test -- tests/routes/notifications.test.ts tests/routes/notificationsLive.test.ts tests/integration/communicationsDomainFlows.test.ts tests/communications/communicationsCore.test.ts

# performance baseline harness
npm --prefix backend test -- tests/perf/notificationsReadPerf.test.ts
```

### Required environment controls

Channel switches:

- `COMMUNICATIONS_EMAIL_ENABLED`
- `COMMUNICATIONS_INAPP_ENABLED`
- `COMMUNICATIONS_INAPP_LIVE_ENABLED`

SMTP transport (one rail for account mail and operational mail; provider disables when host/port are missing):

- `SMTP_HOST`, `SMTP_PORT`
- `SMTP_USER` and `SMTP_PASS` (both set, or both empty)
- `SMTP_FROM` — platform from-address when set; otherwise `SMTP_USER`; otherwise the provider's local fallback `no-reply@localhost`
- The Gmail account pair (`EMAIL_USER`, `EMAIL_PASSWORD`) is retired and is not read
- `AUTH_EMAIL_DEV_SINK_ENABLED` — outside production, accept the message locally instead of contacting SMTP. Ignored when `NODE_ENV` is `production`
- `COMMUNICATIONS_EMAIL_ENABLED=false` skips operational email and does not suppress account mail

Reliability tuning:

- `COMMUNICATIONS_IDEMPOTENCY_WINDOW_MS`
- `COMMUNICATIONS_EMAIL_RETRY_ATTEMPTS` — retries after the first attempt. Default `2`.
- `COMMUNICATIONS_EMAIL_RETRY_BASE_DELAY_MS` — exponential backoff base. Default `250`. `0` retries without waiting.

Event policy overrides (`onDutyManagers` | `allManagers`):

- `RESERVATION_PENDING_MANAGER_POLICY`
- `LOW_STOCK_MANAGER_POLICY`
- `MONTHLY_REPORT_MANAGER_POLICY`
- `WEEKLY_REPORT_MANAGER_POLICY`
- `BUSINESS_PROFILE_UPDATED_MANAGER_POLICY`

Recommended local/staging baseline:

- `COMMUNICATIONS_INAPP_ENABLED=true`
- `COMMUNICATIONS_INAPP_LIVE_ENABLED=true`
- `COMMUNICATIONS_EMAIL_ENABLED=false` (optional local simplification for operational email; account one-time links still send)

### Manual WebSocket checks

Connection/auth:

1. No token -> close `1008 Unauthorized`
2. Invalid token -> close `1008 Unauthorized`
3. Valid user or tenant token -> receive `live.connected`

Push/fallback:

1. Keep valid user connected.
2. `POST /api/v1/notifications` targeting that user.
3. Expect `notification.created`.
4. Disconnect user and create another notification.
5. Confirm REST inbox fallback: `GET /api/v1/notifications/inbox` with the user's bearer token.

### Troubleshooting quick matrix

| Symptom | Likely cause | Check | Fix |
|---|---|---|---|
| No `notification.created` | live disabled | `COMMUNICATIONS_INAPP_LIVE_ENABLED` | enable and restart |
| WS unauthorized | missing/invalid token | auth header/query token | send a valid signed-in JWT |
| Persisted but no live push | user offline/no socket | live counters/registry logs | expected; use REST inbox |
| Slow read endpoints | query/index mismatch | explain stats, query params | tune indexes/projections |
| Auth failure spike | token lifecycle issue | `authFailuresByReason` | fix token refresh/session |
| Push drop spike | socket/network instability | `droppedPushesByReason` | inspect WS/network lifecycle |

### Rollback checklist

1. Disable live *push* quickly if needed: `COMMUNICATIONS_INAPP_LIVE_ENABLED=false` (the upgrade still accepts a signed-in connection)
2. Optionally disable operational email: `COMMUNICATIONS_EMAIL_ENABLED=false` (account one-time links still send)
3. Keep durability path on: `COMMUNICATIONS_INAPP_ENABLED=true`
4. Re-run focused regression tests
5. Validate manual create, domain dispatch, inbox reads, and WS connect behavior
6. Review logs/metrics for elevated failures

## Indexes, migration, and rollback

### Canonical indexes

`notifications`:

- `{ businessId: 1, createdAt: -1 }`
- `{ customersRecipientsIds: 1, createdAt: -1 }`
- `{ employeesRecipientsIds: 1, createdAt: -1 }`

`users`:

- `{ "notifications.notificationId": 1 }`

Definition locations:

- `backend/src/models/notification.ts`
- `backend/src/models/user.ts`

### Deployment notes

- Indexes are additive, no data migration required.
- Build in maintenance windows for large datasets.
- Validate query plans using `explain("executionStats")`.

### Post-deploy checks

- `db.notifications.getIndexes()`
- `db.users.getIndexes()`
- Verify query shapes:
  - `/api/v1/notifications`
  - `/api/v1/notifications/business/:businessId`
  - `/api/v1/notifications/inbox`

### Explain commands

```javascript
// global list
db.notifications
  .find({}, { _id: 1, notificationType: 1, message: 1, businessId: 1, senderId: 1, employeesRecipientsIds: 1, customersRecipientsIds: 1, createdAt: 1, updatedAt: 1 })
  .sort({ createdAt: -1 })
  .limit(20)
  .explain("executionStats");

// business list
db.notifications
  .find({ businessId: ObjectId("<businessId>") }, { _id: 1, notificationType: 1, message: 1, businessId: 1, senderId: 1, employeesRecipientsIds: 1, customersRecipientsIds: 1, createdAt: 1, updatedAt: 1 })
  .sort({ createdAt: -1 })
  .limit(20)
  .explain("executionStats");

// self inbox notification fetch step
db.notifications
  .find({ _id: { $in: [ObjectId("<notificationId1>"), ObjectId("<notificationId2>")] } }, { _id: 1, notificationType: 1, message: 1, businessId: 1, senderId: 1, employeesRecipientsIds: 1, customersRecipientsIds: 1, createdAt: 1, updatedAt: 1 })
  .sort({ createdAt: -1 })
  .limit(20)
  .explain("executionStats");

// user-side inbox ref lookup
db.users.find({ _id: ObjectId("<userId>") }, { "notifications.notificationId": 1 }).explain("executionStats");
```

Validation expectations:

- Indexed query shapes should avoid `COLLSCAN`.
- `totalDocsExamined` should stay near returned docs for targeted queries.

### Index rollback

Drop in this order if required:

1. `db.users.dropIndex({ "notifications.notificationId": 1 })`
2. `db.notifications.dropIndex({ employeesRecipientsIds: 1, createdAt: -1 })`
3. `db.notifications.dropIndex({ customersRecipientsIds: 1, createdAt: -1 })`
4. `db.notifications.dropIndex({ businessId: 1, createdAt: -1 })`

## Performance baseline and history

Baseline harness:

- `backend/tests/perf/notificationsReadPerf.test.ts`

Current snapshots:

- latest rolling:
  - `backend/src/communications/NOTIFICATIONS_PERFORMANCE_BASELINE_SNAPSHOT.json`
- date-stamped history:
  - no dated snapshot is currently checked in.

Notes:

- values are local synthetic baseline numbers (not production SLOs).
- use date-stamped snapshots for before/after optimization comparisons.
- evaluate global read indexing (`createdAt`-first path) only if production telemetry confirms sustained pressure.

## Verification history (latest closure highlights)

- two-user live flow regression:
  - `npm --prefix backend test -- tests/routes/notificationsLive.test.ts tests/routes/notifications.test.ts`
  - result: `2` files, `32` tests passed.
- perf baseline harness:
  - `npm --prefix backend test -- tests/perf/notificationsReadPerf.test.ts`
  - result: `1` file, `1` test passed.
- full backend closure proof:
  - `npm --prefix backend test`
  - result: `40` files, `605` tests passed.
- dispatcher maintenance pass (no behavior change):
  - `npm --prefix backend test -- tests/communications/communicationsCore.test.ts tests/communications/emailChannel.test.ts tests/integration/communicationsDomainFlows.test.ts`
  - result: `3` files, `25` tests passed.

## Related implementation paths

- `backend/src/routes/v1/notifications.ts`
- `backend/src/routes/v1/notificationsLive.ts`
- `backend/src/communications/dispatchEvent.ts`
- `backend/src/communications/services/notificationService.ts`
- `backend/src/communications/live/liveBridge.ts`
- `backend/src/communications/live/connectionRegistry.ts`
