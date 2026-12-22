# ADR-0001: zod request validation and the RFC 9457 problem-details envelope

- **Status:** Accepted (amended 2026-12-22)
- **Date:** 2026-10-10

## Context

The Fastify backend exposes ~150 routes under `/api/v1`. Historically each route
validated input by hand: inline `!field`/`typeof` checks, scattered regexes,
enum `.includes()` calls, a generic `objDefaultValidation` helper, and a single
`isObjectIdValid` guard. Only `notifications.ts` used Fastify's native JSON
Schema, and only `auth.ts` used typed body generics.

This produced four problems:

1. **Inconsistent error responses.** Some routes returned `{ message }`, others
   leaked raw Fastify messages, and clients could not map an error to a form
   field.
2. **Uneven validation.** Some routes checked thoroughly, others trusted the
   body, so malformed data could reach the database.
3. **No sanitization.** Strings were stored with surrounding whitespace,
   control characters and HTML markup intact.
4. **Duplicated rules.** The frontend maintained its own zod form schemas that
   drifted from the backend.

## Decision

Make **zod the single boundary validator** for the backend, via the official
`@fastify/type-provider-zod`, and make **one global error handler** produce
**RFC 9457 `application/problem+json`** for every error.

Concretely:

- Add `zod` (v4) and `@fastify/type-provider-zod`; wire
  `setValidatorCompiler(validatorCompiler)` and
  `setSerializerCompiler(serializerCompiler)` globally. There is no mixed
  Ajv/zod.
- Every route declares body/params/query as a strict DTO (unknown keys
  rejected) that excludes server-owned fields. Request types are inferred from
  the schema with `z.infer`, so types and validation cannot drift.
  - **Documented exception (amended 2026-12-22):** delivery and self-ordering
    pay use the shared `Idempotency-Key` rail in ADR-0020. The client does not
    supply `paymentId`. A sitting may store a server-side attempt identity
    derived from the accepted key so a retried payment resolves to the same
    SalesInstance. Every other server-owned field stays excluded.
- **Sanitization** (normalization + markup stripping) happens once at the
  boundary. No HTML-entity escaping at input; escaping stays at render time.
- Rules that depend on more than one field or on the database stay as named
  **post-parse checks** (cross-field rules); they are not forced into schemas.
- One global error handler formats every thrown error and provider validation
  failure as problem details. Validation failures return `400`. A shared
  `AppError` lets routes raise typed errors the handler formats.
- Shared zod **primitives** (ObjectId, email, trimmed/sanitized/free-text
  strings, coerced number/int/boolean, JSON-field preprocessor) live in
  `packages/schemas/`, free of Node/Mongoose imports, so the frontend can reuse
  them. Backend-only schemas and the multipart helper live in
  `backend/src/schemas/`.

## Consequences

**Positive**

- One validation path and one documented error shape for the whole API.
- Field-level, dotted error paths (`address.city`) clients can map to forms.
- Server-owned fields cannot be set by clients.
- The frontend can import the same primitives, so rules stop drifting.
- Fast, database-free schema-unit tests pin coercion and sanitization.

**Negative / costs**

- This is a large cross-cutting migration; it must proceed one domain per
  commit/PR so each diff stays reviewable.
- Setting the global zod compiler means native JSON-Schema routes stop being
  validated by Ajv. `notifications.ts`'s schema definitions were converted to
  zod in the foundation to keep the compiler coherent; the rest of that
  migration lands in its own ticket.
- The problem-details `type` base URI is a namespace identifier and does not
  need to resolve.

## Amendment (2026-10-28) — WebSocket upgrade authentication

**Context.** A browser cannot set an `Authorization` header on a WebSocket. The live
notifications socket therefore cannot use the ordinary Bearer path, and putting the
access JWT in the URL would expose it to request logs, proxies, and browser tooling.

**Decision addendum.** The client exchanges its access session over authenticated
HTTP (`POST /api/v1/auth/live-ticket`) for a random, one-minute, single-use ticket.
The socket upgrade carries only that ticket (`?ticket=`); the server consumes it and
re-checks the live refresh session, account generation, and account state before
registering the connection. The access JWT never appears in a URL, and request
logging drops query strings so even the short-lived ticket is not written to logs.

This is an explicit exception to the body/query/params rule for the socket upgrade
only. The ticket endpoint itself is an ordinary authenticated route; any future HTTP
route that accepts an access token or ticket in a query or body still uses the shared
zod rail. A WebSocket authentication failure closes the socket with a close code and
sends no RFC 9457 body.

**Consequences.** The socket authenticates without a URL-borne JWT and the credential
lifetime is bounded to the upgrade. The ticket store is process-local session state;
a future multi-instance deployment must share it or issue signed tickets.

## Alternatives considered

- **Keep Ajv and layer zod on top.** Rejected: two validators and two error
  shapes defeats the purpose.
- **Put validation in middleware per route.** Rejected: loses the schema ↔ type
  coupling and the field-level error paths.
- **Keep `{ message }` errors and add `errors[]`.** Rejected: RFC 9457
  problem-details is a standard clients and tooling already understand.
