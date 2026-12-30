# ADR-0020: `/api/v1` attempt idempotency

- **Status:** Accepted
- **Date:** 2026-12-22

## Context

Venue Wi-Fi drops, POS double-taps, and lost replies are normal. A client may
retry the same write many times. Without a shared attempt identity, a retry can
create a second record, charge, kitchen ticket, email, or other lasting effect.

ADR-0006 already requires attempt keys on send, pay, and fulfilment-advance.
Product outcomes live in the realtime-and-concurrency subject. That left the
`/api/v1` contract unspecified: which routes require a key, how the key is
scoped, how long a stored outcome lives, and what a retry returns. Earlier
code used several local patterns (venue-create header, self-order `paymentId`,
profile-save-only helpers); the retrofit removed them in favour of this single
HTTP rail.

Product documents stay in business language and do not name headers or routes.
Building and testing conventions point here for the mechanism.

## Decision

### 1. One shared rail

Every keyed `/api/v1` write uses one reusable attempt-idempotency module.
Staff POS, QR self-ordering, kiosk, and delivery share it. Channel and actor
do not pick a different design.

The rail persists, in MongoDB:

- caller identity
- HTTP method and route
- key
- payload fingerprint
- completed status and body
- any `Set-Cookie` response headers
- expiry

In-memory notification de-dupe stays a side-effect window. It is not the HTTP
attempt rail.

### 2. Three route classes

Every mutating `/api/v1` route is one of:

1. **Keyed.** The write can double-create, double-apply a floor or money act,
   mint a new identity, or fire a lasting side effect (email, notification,
   print, payment capture, stock movement, audit-bearing count). The key is
   required.
2. **Natural.** Repeating the call is already safe: the resource ends in the
   same state and the call fires no lasting side effect. A key is optional.
3. **Auth / session.** Login-family and recovery-request calls stay outside
   required key replay, as listed below.

A later mutating route is classified by the same rules when it lands. The
catalogue in this ADR is updated in that change.

A natural route may also carry one keyed lifecycle transition when the same
endpoint performs safe set-to-value edits. The catalogue names that transition;
it requires the key and replays through the shared rail, while the route's
ordinary edits stay key-optional.

### 3. Header, shape, and client reuse

- The contract header is **`Idempotency-Key`**. The rail still accepts the
  legacy **`X-Idempotency-Key`** on the server for compatibility, while
  first-party clients send only the standard name.
- On a keyed route the key is required: trimmed, non-empty, maximum **255**
  characters. First-party clients send a UUID.
- The client mints one key per intentional act and reuses that key and body on
  every retry of that act. A second Pay, a second Send, or a corrected payload
  uses a new key. First-party web clients do this in the shared HTTP layer.
- Keyed responses echo `Idempotency-Key`, including on replay.

### 4. Scope and fingerprint

A stored attempt is scoped to **caller identity + HTTP method + route + key**.

- Signed-in caller identity is the User.
- Public signup binds the normalized email as well, so two people cannot
  replay each other’s attempt.

The fingerprint is method + path + canonical body, plus the query string when
the route uses one.

### 5. Retry outcomes

- Same key and same fingerprint **replay the original status and body**,
  including `201` on create. Replay does not flatten to `200`. Any
  `Set-Cookie` header the original committed reply set or cleared is restored
  on replay, so a retried sign-up keeps the same browser session.
- Same key and a different fingerprint are rejected with **`409`**.
- A duplicate that arrives while the first call is still running never starts
  a second execution. The contract is **`409`**; the client retries the same
  key. A short server wait before that conflict is allowed.
- A pending attempt holds a short lease. If a crash, restart, or abandoned
  connection leaves it pending, a same-key retry after the lease expires
  atomically reclaims the attempt and executes; a live in-flight duplicate
  still conflicts. A running handler renews its lease so it is not reclaimed
  while still live, and a reclaimed attempt's old handler cannot overwrite the
  new outcome.
- A missing, blank, or overlong key on a keyed route is **`400`**.
- Completed success **and** completed definitive failure are stored and
  replayed. Only an uncommitted first attempt may run again. A new try after
  a completed decline uses a new key.
- An ambiguous server failure (408 or 5xx, including an internal 500) leaves
  the attempt open: the client keeps its key, and the server releases any
  pending row. A same-key retry re-executes only when no outcome was recorded;
  when a successful handler outcome was recorded before response serialization
  (or atomically with a transactional domain write), that original outcome
  replays instead.
- If the key already completed, **replay wins** over a stale version token.
  Version checks apply to a new attempt.
- Stored outcomes live **24 hours**, then expire. After expiry a retry is a
  new attempt and still hits lifecycle rules, so send, close, and charge still
  cannot double-apply.
- A *new* attempt that the lifecycle no longer allows remains the owning
  route’s existing conflict.

Requests that never start executing (validation, missing key) store nothing.
An access or authorization refusal (401, or a 403 from the access and
authorization checks) also leaves no stored attempt or replay entry, so a retry
with the same key after access is granted executes normally. Domain declines
such as a declined payment remain completed, replayable outcomes.

The domain write and the stored success share one transaction whenever the
write is transactional.

### 6. Self-order and delivery pay

Self-order and delivery pay use this rail’s `Idempotency-Key`. The client no
longer sends `paymentId` as a second idempotency design. A sitting may still
store a server-side attempt identity derived from the accepted key. ADR-0001
and ADR-0003 are amended to match.

### 7. Auth / session split

Retry-safe:

- signup
- one-time token consume: confirm email, reset password, confirm email change
- authenticated email-change request and password change (keyed; they fire
  lasting credential or email effects)

Outside required key replay:

- login, Google sign-in, refresh, live-ticket (each mints session material)
- logout and set-mode (naturally safe to repeat)
- recovery and confirmation *requests* (anti-enumeration). Those sends still
  use cooldown so a retry does not spam mail.

### 8. Inbound provider events

When Stripe or a courier provider later delivers inbound events, the
**provider event id** is the attempt identity on this same rail, so a repeated
webhook cannot apply the payment or delivery twice.

### 9. Current `/api/v1` catalogue

**Keyed**

- `POST /api/v1/batches`
- `POST /api/v1/batches/:batchId/advance`
- `POST /api/v1/orders`
- `PATCH /api/v1/orders/:orderId/manual-discount`
- `PATCH /api/v1/orders/:orderId/void`
- `PATCH /api/v1/orders/:orderId/invitation`
- `DELETE /api/v1/orders/:orderId`
- `POST /api/v1/payments`
- `POST /api/v1/salesInstances`
- `POST /api/v1/salesInstances/selfOrderingLocation/:selfOrderingLocationId/openTable`
- `POST /api/v1/salesInstances/delivery`
- `POST /api/v1/salesInstances/selfOrderingLocation/:selfOrderingLocationId`
- `PATCH /api/v1/salesInstances/:salesInstanceId/transferSalesPoint`
- `POST /api/v1/salesInstances/:salesInstanceId/requestBill`
- `POST /api/v1/salesInstances/:salesInstanceId/forward`
- `POST /api/v1/salesInstances/:salesInstanceId/closeZeroOwedBill`
- `POST /api/v1/salesInstances/:salesInstanceId/transferOrders`
- `POST /api/v1/salesInstances/:salesInstanceId/handover/request`
- `POST /api/v1/salesInstances/:salesInstanceId/handover/accept`
- `POST /api/v1/salesInstances/:salesInstanceId/handover/decline`
- `POST /api/v1/salesInstances/:salesInstanceId/handover/cancel`
- `POST /api/v1/business`
- `PATCH /api/v1/business/:businessId`
- `POST /api/v1/business/:businessId/request-email-verification`
- `POST /api/v1/employees`
- `DELETE /api/v1/employees/:employeeId`
- `POST /api/v1/business/:businessId/goods`
- `DELETE /api/v1/business/:businessId/goods/:businessGoodId`
- `POST /api/v1/business/:businessId/goods/:businessGoodId/reactivate`
- `POST /api/v1/business/:businessId/choice-groups`
- `DELETE /api/v1/business/:businessId/choice-groups/:choiceGroupId`
- `POST /api/v1/business/:businessId/subcategories`
- `DELETE /api/v1/business/:businessId/subcategories/:subcategoryId`
- `POST /api/v1/business/:businessId/sales-points`
- `DELETE /api/v1/business/:businessId/sales-points/:salesPointId`
- `POST /api/v1/business/:businessId/sales-points/:salesPointId/reissue-qr`
- `POST /api/v1/business/:businessId/sales-points/:salesPointId/reactivate`
- `POST /api/v1/ratings`
- `POST /api/v1/reservations`
- `PATCH /api/v1/reservations/:reservationId`
- `DELETE /api/v1/dailySalesReports/:dailySalesReportId`
- `PATCH /api/v1/dailySalesReports/:dailySalesReportId/close`
- `PATCH /api/v1/dailySalesReports/:dailySalesReportId/reconcile`
- `PATCH /api/v1/inventories/:inventoryId/close`
- `PATCH /api/v1/inventories/:inventoryId/supplierGood/:supplierGoodId/updateCount`
- `DELETE /api/v1/users/:userId/image`
- `POST /api/v1/auth/signup`
- `POST /api/v1/auth/confirm-email`
- `POST /api/v1/auth/reset-password`
- `POST /api/v1/auth/confirm-email-change`
- `POST /api/v1/auth/request-email-change`
- `POST /api/v1/auth/change-password`

**Natural**

- `PATCH /api/v1/notifications/inbox/read-all`
- `PATCH /api/v1/notifications/inbox/:notificationId/read`
- `DELETE /api/v1/notifications/inbox/:notificationId`
- `POST /api/v1/business/:businessId/goods/:businessGoodId/mark-unavailable`
- `POST /api/v1/business/:businessId/goods/:businessGoodId/clear-unavailable`
- `PATCH /api/v1/orders/:orderId`
- `PATCH /api/v1/salesInstances/:salesInstanceId`
- `PUT /api/v1/salesInstances/:salesInstanceId/customerReceiptEmail`
- `PATCH /api/v1/business/:businessId/goods/:businessGoodId`
- `PATCH /api/v1/business/:businessId/choice-groups/:choiceGroupId`
- `PATCH /api/v1/business/:businessId/subcategories/:subcategoryId`
- `PATCH /api/v1/business/:businessId/sales-points/:salesPointId`
- `PATCH /api/v1/employees/:employeeId` — natural for HR field edits;
  terminating a live membership requires `Idempotency-Key`.
- `PATCH /api/v1/owners/companies/:companyId`
- `PATCH /api/v1/users/:userId`
- `PATCH /api/v1/dailySalesReports/:dailySalesReportId/calculateBusinessReport`
- `PATCH /api/v1/dailySalesReports/:dailySalesReportId/calculateUsersReport`
- `POST /api/v1/auth/logout`
- `POST /api/v1/auth/set-mode`

**Auth / session (no required attempt key)**

- `POST /api/v1/auth/login`
- `POST /api/v1/auth/google`
- `POST /api/v1/auth/refresh`
- `POST /api/v1/auth/live-ticket`
- `POST /api/v1/auth/request-email-confirmation`
- `POST /api/v1/auth/resend-email-confirmation`
- `POST /api/v1/auth/request-password-reset`

**Retrofit.** The writes already built through Phase 3.6 were retrofitted
onto this catalogue when the rail landed (build-order row 0.13). All currently
registered keyed routes require `Idempotency-Key`; natural and auth/session
routes keep their classes; client `paymentId`, local venue-create, and
profile-save-only retry patterns are retired. Unbuilt mutating routes inherit
this rail when they land.

## Consequences

- **Positive:** One retry contract for every channel; clients can retry safely;
  product docs stay free of headers and routes.
- **Negative / follow-on:** Clients must hold attempt keys; the rail needs a
  MongoDB collection and TTL; already-built mutating routes need a retrofit.
  ADR-0006 still owns live transport, version tokens, and lifecycle blocks.
- **Amends** ADR-0001 (client `paymentId` exception), ADR-0003 (payment-id
  uniqueness as the self-order retry key), and ADR-0006 point 4 (scope of
  attempt keys). Does not supersede ADR-0004, ADR-0005, or ADR-0016.
