# ADR-0003: Soft delete across all domain models

- **Status:** Accepted (amended 2026-12-22)
- **Date:** 2026-10-13

## Context

The API deletes domain documents outright. `DELETE` routes call Mongoose
`deleteOne`/`deleteMany` (users, employees, orders, and so on), and some of them
unlink related records by mutation. There is no recovery path: once a document
is removed it is gone, and there is no durable record that it ever existed.

Several forces push against hard deletion:

- **Data integrity.** A delete can silently destroy records other documents and
  other people depend on (a user with order history, a business with staff and
  stock). Referential integrity is not enforced by the database.
- **Recoverability.** Accidental deletions and users who leave and return are
  both real; an account that can be restored is worth more than one that cannot.
- **Auditability.** Reports and support need to know that a document was
  removed, when, and by whom, without the document vanishing.
- **Cross-cutting consistency.** Every feature subject needs the same answer to
  "what happens when this is deleted?", and an ad-hoc per-subject answer drifts.

## Decision

Adopt **soft delete as the single deletion model for all domain models**, with
the two narrow exceptions defined below: transient, order-less sales instances,
and cancelled orders.

Concretely:

- Every domain model carries a **server-owned deleted marker** — a `deleted`
  boolean — plus a **`deletedAt` timestamp**. Neither is ever set by a client;
  both are excluded from request DTOs like every other server-owned field.
- **No route hard-deletes a domain document**, apart from the two exceptions
  below. "Delete" operations set the marker and the timestamp. Queries default
  to active-only, with an explicit opt-in to include deleted documents where a
  feature needs them.
- **Uniqueness is enforced among active documents** through partial unique
  indexes, so a value freed by a deleted document can be reused; reusing a
  soft-deleted identity's email means **reactivating** that document, not
  creating a duplicate. The sales-instance payment id is the exception below.
- **Reactivation** clears the marker and the timestamp. For identities where
  access must be re-proven, reactivation additionally requires a confirmation
  delivered out of band (email), so possession of a value alone cannot restore
  a deleted account.
- **Account deletion is two-phase.** A user's deletion request first enters a
  **pending-deletion** window (during which sign-in still works so the request
  can be cancelled); after the window the soft-delete marker is applied. A user
  whose businesses would be orphaned must transfer or close them first; deletion
  does not cascade into other people's records.
- **Transient, order-less sales instances are discarded, not soft-deleted.** A
  sales instance that recorded no orders — a tab opened and closed empty, or
  deleted while empty — is removed outright. It captured nothing and nothing
  references it, and keeping it would leave phantom sittings in availability,
  reports, and audits. The discard re-checks at write time, outside the read
  that decided the sitting was empty. If orders appeared before that write, the
  sitting is marked deleted and kept. A transient session that holds no lasting
  record may be dropped.
- **A sales-instance payment id is not an active-only unique value.** It is the
  server-side attempt identity for a delivery or self-order payment, derived
  from the accepted `Idempotency-Key` (ADR-0020). The unique index covers
  active and soft-deleted sittings, so a retry resolves to the sitting that
  already holds that identity.
- **Cancelled orders are hard-deleted.** Cancelling a sent order removes it from
  the bill and from reporting and restores the stock it moved; it leaves no
  billable record to keep. A cancelled order is therefore erased rather than
  marked. Its retained counterpart is the **void**: a voided order stays on the
  bill, uncharged, and in reporting, because a void records something sold and
  not charged, whereas a cancellation is a correction that leaves nothing.

## Consequences

**Positive**

- No delete can destroy data other records depend on; integrity is preserved.
- Accidental deletions and returning users are recoverable.
- Deletions are auditable (who, when) without losing the document.
- One consistent rule every feature subject can apply.

**Negative / costs**

- Storage grows without bound unless a retention/purge policy is defined; a
  genuine "right to erasure" request needs an explicit hard-erasure path that
  respects referential integrity.
- Every query, index, and uniqueness constraint must account for the deleted
  flag; partial indexes and default filters become load-bearing.
- Reactivation has security implications, so identity reactivation is gated on
  out-of-band confirmation rather than an in-app action alone.
- **"No route hard-deletes a domain document" no longer holds literally.** A
  transient, order-less sales instance is discarded rather than marked, and a
  cancelled order is erased rather than retained; any future exception of the
  same shape has to be argued deliberately rather than assumed.

## Amendment (2026-10-18) — platform retention purge

**Context.** Soft-delete without any physical removal grows storage without bound
(already noted under Consequences). Plan creation quotas and a platform
retention policy are owned by the plan-quotas-and-data-retention product subject.

**Decision addendum.** Soft-delete remains the only deletion model for **routes
and console operators**. In addition, Project Imperium may run **retention
purge**: automatic physical removal of **already soft-deleted** domain documents
after platform-wide class delays (operational versus legal and financial), and
**only** when a **data-integrity rule** passes — no remaining retained document
(active or soft-deleted and not yet purged) still requires that identity.
Operators never hard-delete identities to bypass that path. Nulling references
solely to force eligibility is forbidden.

**Consequences.** The negative “storage grows without bound” is addressed by
retention purge; integrity and recoverability during the soft-delete window
remain. Product behaviour and catalogue constants live in the plan-quotas-and-
data-retention subject, not in this ADR’s implementation notes.

## Amendment (2026-10-26) — audit entries are outside soft delete

**Context.** The append-only audit entry rail records who performed a
controlled act, what was done to which business object, and when. An audit
entry is a ledger record, not an ordinary domain document: history cannot be
rewritten, and a later correction is a new entry beside the prior one.

**Decision addendum.** An audit entry is an **append-only ledger record outside
the soft-delete model**. It carries no `deleted` marker and no `deletedAt`, is
not registered in the soft-delete backfill set, and has no ordinary delete
route. The store only inserts; it exposes no update and no delete. Retention
purge of a parent remains the concern of the later plan-quotas-and-data-
retention row, which may remove the parent only under the data-integrity rule;
this amendment does not add a staff or console purge of the trail alone.

**Consequences.** The ADR's "all domain models" rule now has a named exception:
audit entries are outside it by design. A soft-delete or ordinary delete path
must never be pointed at the audit collection, and a later physical-retention
row must treat trails together with their parent rather than as ordinary
soft-deletable documents.

## Amendment (2026-10-28) — refresh sessions are session state, not domain documents

**Context.** A refresh-session row records one issuance of an access/refresh pair for
a signed-in User or Business. It exists only for the life of that session, is marked
revoked on sign-out, and expires. It has no user-authored content and nothing else
in the domain references it.

**Decision addendum.** Refresh-session rows are **outside the soft-delete model**.
They carry no `deleted` marker or `deletedAt`, are not registered in the soft-delete
backfill set, and do not need a delete route. Revoking and expiring a session is
session lifecycle, not deleting a domain document. The model carries a TTL index on
`expiresAt`, so MongoDB removes expired rows, and sign-out marks the presented row
revoked. This exception does not authorize hard-deleting any domain document; it only
names session state that was never a domain document.

**Consequences.** The ADR's "all domain models" rule now has a second named exception
beside audit entries. A future retention-purge or DSAR path must not treat refresh
sessions as ordinary soft-deletable domain rows. Expired session rows no longer
accumulate.

## Alternatives considered

- **Hard delete with backups.** Rejected: recovery is coarse and slow, and the
  database cannot guarantee referential integrity.
- **Per-subject deletion rules.** Rejected: they drift and re-litigate the same
  question in every subject document.
- **A `deletedAt` timestamp alone.** Rejected: an explicit boolean keeps queries
  and partial indexes cheap and unambiguous alongside the timestamp.
- **Cascade deletes.** Rejected: deleting one document must never silently
  remove records that belong to or are depended on by others.
