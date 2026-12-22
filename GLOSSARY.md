# Glossary

*Created by the skill setup-matt-pocock-skills*

Shared vocabulary for the restaurant-pos codebase. Use these terms exactly;
don't drift to synonyms the glossary avoids.

## DTO

Data Transfer Object. A strict zod schema that describes **only the fields a
client may send** for one route (body, params, query). Unknown keys are
rejected. DTOs are not model mirrors: they exclude every [server-owned
field](#server-owned-field) and are the single source of request validation and
request types. Client-submitted DTOs live in `packages/schemas/`; backend-only
DTOs and helpers live in `backend/src/schemas/`.

_Avoid_: "request model", "payload schema".

## Server-owned field

A value the server derives or controls and a client must never set:
`password` on reads, `verificationToken`, `resetPasswordToken`,
`resetPasswordExpires`, `refreshSessionVersion`, `emailVerified`,
`averageRating`, `ratingCount`, computed `totalAmount`, `qrCode`, `deleted`,
`deletedAt`, `deletedBy`. Server-owned
fields are excluded from every DTO; if a client sends one it is rejected as an
unknown key.

## Source of truth

Where a definition actually lives. The Mongoose models in `backend/src/models/`
are the **domain** source of truth (fields, enums, computed values). A route's
zod DTO is the source of truth for **what a client may send**. A parity test
asserts that DTO field names match the intended model fields so the two cannot
drift silently.

## Sanitization

Normalization plus markup stripping applied once at the HTTP boundary:

- trim and collapse whitespace,
- strip control characters and null bytes,
- lowercase emails,
- coerce numeric and boolean strings (essential for multipart),
- strip HTML markup from free-text fields.

No HTML-entity escaping happens at input; escaping stays at render time so
stored text is not double-escaped.

## Cross-field rule

A validation rule that depends on more than one field, or on the database, and
therefore cannot live in a field-level schema. Cross-field rules stay as named
post-parse checks (e.g. `ordersArrValidation`, `isScheduleOverlapping`,
occupancy guards) called after the DTO has parsed.

## Problem details

The RFC 9457 error document, served as `application/problem+json`. Every error
response — thrown error, provider validation failure, unexpected exception — is
produced by one global handler and has the shape `{ type, title, status,
detail, instance, errors? }`. `type` is
`https://restaurant-pos.app/errors/<slug>`; `errors[]` carries field-level
errors with dotted paths (`address.city`) for validation failures. Validation
failures return `400`.

## Multipart helper

The shared `parseMultipart` function in `backend/src/schemas/multipart.ts`. It
buffers `req.parts()`, JSON-parses designated fields, collects files, and
validates the resulting field object against a DTO — so multipart routes
validate exactly like JSON routes instead of hand-parsing strings.

## AppError

The typed error routes raise (`backend/src/errors/appError.ts`). The global
handler formats every `AppError` as a problem-details document. Routes must not
hand-build error bodies.

## Idempotency key

A client-generated attempt identity sent as `Idempotency-Key` with a keyed
`/api/v1` write: any mutation that can double-create, double-apply a floor or
money act, mint a new identity, or fire a lasting side effect. Scoped to caller,
method, route, and key so retries of the **same attempt** replay the stored
outcome; a new intentional act uses a new key. Same key with a different
payload is rejected. Product outcomes are in the realtime-and-concurrency
subject; the HTTP rail is ADR-0020. ADR-0006 owns how that rail sits with
version tokens and lifecycle blocks.

_Avoid_: reusing "request id" for a different attempt, treating the key as a
resource id, or using a body `paymentId` as a second client key.

## Optimistic concurrency

A write carries the **version** (or equivalent concurrency token) the client
last observed. If the server version has moved, the write is rejected as a
conflict and the client must reload server truth before retrying with a new
intent. Complements lifecycle checks and idempotency keys (ADR-0006).

_Avoid_: "last-write-wins" for checks, payments, or kitchen sends.

## No removal

A structured order-line selection that removes a **modifiable ingredient** from a recipe-based good. The guest pays the full selling price; the order's recorded cost and inventory use fall by that ingredient's recipe cost and quantity. It never changes the good's allergens or preparation time. A line-level `No` never changes availability by itself (a Sold out good stays Sold out). Distinct from a **manager-approved ingredient shortfall exemption**, which keeps a good Available while omitting a short ingredient on every new sale. "Less" is not modelled; it stays an order comment.

_Avoid_: "modifier" for everything, "remove ingredient" as a free-text note.

## Ingredient shortfall exemption

A manager decision on a **stock-shortfall confirmation**: keep selling the affected business goods while omitting a short (or missing) **recipe** ingredient from inventory and recorded cost until stock recovers or the exemption is revoked. Selling price and allergens stay unchanged. Not offered when a **simple item**'s sole supplier good is short. Not a guest `No` and not the floor **86** (Manually unavailable) switch. Confirm sold out, keep-selling, and revoke are audited.

_Avoid_: treating every short ingredient as automatic Sold out.

## Choice group

A venue-defined, reusable, single-select group of labels assigned to a good (for example `Doneness`). A choice has no price, cost, inventory, allergen, or preparation-time effect. It is not an add-on.

_Avoid_: "modifier group" when it carries a price; that is an add-on.

## Subcategory

A node in a venue's **subcategory tree** beneath one sellable **main category** (Food, Beverage, Set Menu, Merchandise, Other). The platform seeds a default tree per category on first read; the venue may add its own nodes at any depth. A business good belongs to exactly one subcategory. Seeded nodes keep their platform labels; venue-added labels are unique among active siblings.

_Avoid_: "menu group" as a separate entity; the tree is the grouping. "Category" alone when you mean a subcategory node.

## Choice

One label inside a choice group, selected on an order line.

## Modified line

An order line carrying at least one `No` removal or choice selection. It is marked as modified on prep surfaces and on the bill.

## Expo screen

The pass-side control screen that shows a whole batch across every prep-area slice, coordinates production, and can mark items and slices done. It is distinct from the prep main/sub screens and the handoff screen, though most venues run expo and handoff on the same physical device.

_Avoid_: "runner screen", "delivery screen".

## Handoff screen

The control screen that shows ready work, courier status, and the `Delivered` action. Expo staff operate it; runners do not operate screens. It replaces the former delivery screen.

_Avoid_: "runner screen", "delivery screen".

## Recall

The narrow, audited fulfilment gesture that moves a `Ready` item or ticket back to `Preparing`. The fulfilling station may recall its own item or ticket within 5 minutes; supervisor and above after that and before `Delivered`; managers and above before `Delivered`. `Delivered` never moves backward, and the original sent time is kept.

_Avoid_: "reverse", "undo fulfilment", "send work back".

## Ticket deadline

The per-slice target time equal to the longest preparation time among the slice's lines. It starts at `Sent`, or at release for a held batch. Warning is at 75%, late at 100%.

## KDS coverage

The share of a period's fulfilment slices whose `Preparing` and `Ready` were both set on a prep or expo screen. Coverage itself is always shown; the kitchen timing metrics publish only when coverage is at least 80%.

_Avoid_: treating POS or close-sweep transitions as KDS-driven.

## Handover pass

The self-service batch's handover identity: an opaque token, the batch
identification code, and — for QR self-ordering and kiosk — a handover QR. It is
receipt content, not a fiscal number, and it is distinct from the sales point QR,
the gift card QR, and the review QR.

## Handover QR

The QR that encodes a handover pass token. Staff scan it in their own signed-in
Business session, or enter the identification code as a fallback, to mark the
selected Ready items (QR self-ordering) or the whole batch (kiosk and delivery)
Delivered.

_Avoid_: calling it the "receipt QR" or the "review QR".

## Order reference

The customer-facing label for the batch identification code on a delivery
receipt. Delivery receipts carry no handover QR.

## Delivery method

How a venue fulfils delivery: **Own delivery** or one connected third-party
courier provider. One method is active at a time.

## Own delivery

The venue arranges its own courier outside Project Imperium. No provider call is
made; staff may record handover on a screen or POS, and the daily close
reconciles a batch with no staff handover action.

## Courier provider

A third-party delivery company in the global provider catalogue. Project Imperium
requests, confirms, and cancels courier work through a provider-agnostic
boundary; the provider's own courier app remains authoritative for pickup and
last mile.

## Courier provider connection

A Business's connection to one provider, carrying write-only credentials, a
connection status, who connected it, when, and the last error.

## External delivery reference

The provider's identifier for one delivery, stored so later handover and
cancellation calls refer to the same delivery.

## Courier request

The outbound action that asks a connected provider to dispatch a courier for a
paid delivery batch at batch send. It carries the batch deadline as the ready
time.

## Courier handover

The outbound action that tells a connected provider the batch was handed to its
courier. It is raised only when a staff screen or POS action records Delivered; a
venue with no staff handover action skips it.

## Courier cancellation

The outbound action that tells a connected provider to cancel a requested
delivery because the order was cancelled before handover. A refund alone does not
trigger it.

## Delivery sync state

The current state of one provider action: not requested, requesting, requested,
request failed, handover synced, handover failed, not used, cancelled, not
connected, or own delivery.

## Delivery sync log

The operational record of provider call attempts: provider, action, external
delivery reference, attempt number, response code, error, and time. It is not an
audit-trail entry and never stores credentials.

## Print connector

The always-on system service, run on a venue-owned Windows 10/11 or macOS PC,
that the cloud hands print work to and that alone drives local USB or network
printers. The PC may also run the POS or back office. It is not a staff session,
not a self-hosted copy of the product, and not a shared login.

_Avoid_: "print server", "print agent", "headless box".

## Primary WAN

The venue's main internet path through the supported router. It must pass the
onboarding speed and latency test. The optional 5G SIM is failover, never a
primary path.

## POS VLAN

The dedicated network and SSID for the venue PC, printers, screens, and staff
devices, separate from guest WiFi.

## Display lease

A route- and action-scoped device grant opened by a manager so a prep, expo,
handoff, or pickup screen can run at a location. It survives the manager signing out, is
revocable in Manage, cannot reach money or configuration, and is **not** a staff
session and authenticates no person.

_Avoid_: "kiosk mode", "device login", "shared screen session".
