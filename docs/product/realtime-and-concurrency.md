# Realtime and concurrency

> **About this document.** This is the **target-state source of truth** for live updates and concurrency in Project Imperium — which surfaces stay on live server truth, how reconnect and stale UI behave, and who wins or is blocked when sales instances, batches, and settlement collide. It is written for two readers: AI agents that build the product and engineers onboarding onto it. It describes realtime and concurrency as they are *meant to be* — capabilities are stated as commitments, without built/planned tags. It is self-contained: it links to no other document.

---

## 1. Scope

This subject owns **live data** and **conflict outcomes** across Project Imperium. It covers:

- the commitment that every entitled open screen works on **live** server truth;
- **reconnect** and **disconnected** behaviour (including that mutating actions are blocked while offline);
- **stale action** outcomes when a client’s view has fallen behind;
- concurrency rules for **sales instances**, **draft and send**, **settlement**, and **fulfilment**;
- **same-attempt replay** for every write that can double-create, double-apply a floor or money act, mint a new identity, or fire a lasting side effect, including **handover pass** scans and **delivery provider** actions;
- **ordering-session** isolation for concurrent self-service baskets; and
- that transport mechanics are decided in **ADR-0006**, and attempt-identity mechanics on the API are decided in **ADR-0020**, not here.

It deliberately does **not** cover:

- **what** each surface displays or which lifecycle stages a sitting walks — sales-points-and-instances, orders, order-flow, printers-and-screens, and sibling subjects own those behaviours; this subject owns that they update live and how conflicting writes resolve.
- **notification catalogue and persistence-first delivery** — the notifications subject. Live push of inbox items follows this subject’s live-surface rule; storage and email copies stay with notifications and emails.
- **email** as a channel — emails are best-effort and are **not** a live surface.
- **plan entitlements and feature flags** — monetization and the feature-flags subject (Superadmin owns console toggles). This subject assumes the actor is already entitled to the surface.
- **exclusive editor locks** (“only Alice may open this tab”) — stage 1 does not use them; responsible-employee attribution stays with sales-points-and-instances.
- **offline write queues or local-first sync** — Project Imperium is online-only (product overview).

---

## 2. Domain model and vocabulary

### Entities

This subject introduces **no new persistent business entity**. It constrains how existing entities — sales instances, orders, batches, payments, fulfilment slices, stock, notifications, and every other domain record an entitled screen shows — are observed and mutated under concurrency.

### Terms this subject introduces

- **Ordering session** — the client session that owns one self-service **basket** from the moment ordering starts until pay-to-commit, abandon, or session end. Many ordering sessions may target the same sales point (or the virtual Delivery point) at once; baskets never merge across sessions.
- **Stale action** — a mutating attempt the server rejects because the client’s view no longer matches server truth (or the lifecycle no longer allows the act). The actor is told clearly; the UI must refresh to current truth before they retry with a new intent.
- **Same attempt** — a retry or double-tap of one intentional act (one Send, one Pay, one fulfilment advance, one handover scan, one courier call, one create, one close, or any other act that can otherwise run twice). A same attempt yields the **same business outcome**, never a second kitchen ticket, second charge, second delivery, second courier dispatch, second record, or second lasting side effect. A new intentional act is a new attempt.
- **Live surface** — any entitled open screen in the Customer app, Business app, or Superadmin console. While connected, it reflects server truth continuously.

Terms reused rather than redefined here: **Business**, **Sales point**, **Sales instance**, **Staff tab**, **Order**, **Batch**, **Identification code**, **Handover pass**, **Handover QR**, **Courier request**, **Courier handover**, **Courier cancellation**, **Fulfilment slice**, **Fulfilment status**, **Bill**, **Payment**, **Outstanding balance**, **Guest basket**, **Pay-to-commit**, **Notification**, and **soft delete**.

---

## 3. Capabilities

### 3.1 The whole product is live

- Project Imperium is **live by design**. Every **live surface** an entitled person has open — POS, Host and floor occupancy, fulfilment and pickup boards, stock and inventory views, inbox, customer order status, Manage screens, Superadmin operational screens, public venue and menu browse while viewing, and every other entitled open screen — works on **current server truth**, not a stale local copy that drifts.
- When another actor changes something the open screen shows, that screen updates **without a manual refresh**.
- **Email** is not a live surface. Inbox items remain **persistence-first** (notifications subject); live push accelerates delivery to online recipients.
- A **closed or historical** period opened as finished work stays consistent with server truth: if that period is later **reopened or amended**, the open screen **refreshes** so it does not keep a wrong closed picture. This subject does not invent a separate streaming-analytics product beyond “the screen shows current server data.”

### 3.2 Disconnect and reconnect

- Connectivity is required. There is **no offline mode** and **no offline write queue**.
- **Print work is different.** Print jobs are durably queued server-side per logical printer and delivered to a connector when it reconnects, idempotently, with per-kind expiry (printers-and-screens subject). That queue is server-side print work, not an offline write queue; a failed print is retried and alerted and never blocks payment, and the queue never lets a person's blocked mutation through.
- When the live connection drops, the UI shows a clear **disconnected / reconnecting** state. The person may still see the last known screen **read-only**.
- **Mutating actions are blocked** until the connection is restored and the client has **resynced** to server truth.
- On reconnect, the client loads server truth. Any local draft that lost a conflict or lifecycle race is **discarded or replaced** from the server — never silently applied on top of newer truth.

### 3.3 Conflict model (general)

Structural writes follow four complementary rules (how the platform enforces them is ADR-0006 and ADR-0020):

1. **Stale action** — a write that would overwrite based on an out-of-date view is rejected; the UI refreshes; the actor may retry with current truth.
2. **Same-attempt replay** — retries and double-taps of one intentional act return the **same** outcome. This covers Send, Pay, fulfilment advance, handover, courier calls, creates, closes, and every other write that can otherwise run twice. A same-attempt replay wins even when the client still holds a stale view from the lost first reply. A write that only sets a value to the state it already holds, and fires no lasting side effect, may succeed as a natural repeat.
3. **Lifecycle block** — a *new* act that the current state forbids (already sent, already closed, invalid fulfilment jump) fails with a clear reason; no silent overwrite.
4. **Compatible concurrent adds** — two actors adding **different** draft lines on the same staff tab both succeed when the server can apply both without clobbering the same line.

Stage 1 uses **no exclusive editor lock**. Two staff may open the same staff tab; live updates keep them aligned. Operational practice may still assign one responsible employee per tab (sales-points-and-instances); the product does not hard-lock the tab to one device.

### 3.4 Staff tab: draft, send, void, and edit

- Two staff editing the same open staff tab is uncommon and not the intended floor pattern, but the product **must** behave safely if it happens.
- **Compatible adds** of different draft lines both succeed; each actor sees the other’s lines live.
- **Same draft line, concurrent edits** (two actors change quantity, add-ons, or notes on the **same** line): the first successful write wins; the second is a **stale action** — no silent last-write-wins merge of conflicting edits on one line.
- **Send:** the first successful send commits those draft lines into a batch (identification code, stock, kitchen). A **same attempt** replay returns that batch. A **new** attempt to send lines **already sent** is a lifecycle block — **no second kitchen ticket**. Draft lines the first send did not include may still go out as a **later batch** (multi-batch sittings remain normal).
- **Void or edit racing send** on the same draft lines: the server applies commits in order. Send-first makes those lines sent and **immutable** (orders subject). A draft void or edit of them fails. A sent line is recovered by void or cancel, then re-order, or by a manager's manual discount on price. Void/edit-first removes or changes those drafts; send applies only to what remains. There is **no silent dual success** on the same draft line.

### 3.5 Self-service: ordering sessions

- On **QR self-ordering**, **kiosk**, and **delivery**, many customers order at the same time. Each **ordering session** owns its own basket from the start of ordering.
- Baskets **never merge** because they share a sales point or the virtual Delivery point. Sharing a table QR does not share a basket.
- Each successful **pay-to-commit** creates its **own** sales instance, one batch, **identification code**, and **handover pass**. No instance or batch exists before full payment is accepted. Abandoned sessions leave no shared basket for others.
- A **kiosk** is one ordering session per terminal use. Journey sequencing remains with the order-flow subject; sales-points-and-instances owns instance creation at pay.

### 3.6 Settlement

- A **same attempt** payment retry returns the same payment outcome — never a second charge for that intentional pay.
- Two **different** attempts that would **fully settle** the same bill: the first valid payment applies; the second is blocked (or cannot over-collect). An instance already **Closed** rejects further settle.
- Concurrent **partial** payments that each fit under the remaining outstanding balance both succeed in server commit order; live UI updates between them. Outstanding balance and over-tender rules stay with the payments-and-tax subject.

### 3.7 Fulfilment and handover

- Advancing a fulfilment slice (Sent → Preparing → Ready → Delivered) is **forward-only**, with one narrow exception: the audited **recall** gesture may move `Ready` back to `Preparing` within the allowed window (ADR-0015). Same-attempt replay and a client that applies a status the slice **already holds** succeed as success / no-op.
- Except for recall, an **invalid or backward** jump is a lifecycle block. `Delivered` never moves backward, and prep history is otherwise view/reprint only (printers-and-screens).
- Different slices of the same batch remain independent (orders subject).
- A **handover pass** scan is a same-attempt act. Two devices scanning the same pass at once: the first successful scan applies to the items it selected; the second sees the updated batch and applies only to items still Ready and undelivered. Already-delivered items are a **no-op**, never a second delivery.
- **QR self-ordering** handover is cumulative: later scans may deliver remaining Ready items under the same pass. **Kiosk** and **delivery** handover is whole-batch: the first successful action marks the batch Delivered; a concurrent second action is a no-op.
- A pass scan while disconnected is blocked under §3.2. A cancelled or fully delivered pass is a lifecycle block; a refunded-but-not-cancelled batch remains collectable. The staff surface shows the current state without exposing customer data.
- A **manager-and-above override** that marks Delivered without a pass is a distinct act with its own recorded actor and time; it is not a same-attempt replay of a scan.

### 3.8 Delivery provider actions

- A **courier request**, **courier handover**, and **courier cancellation** are idempotent per delivery batch and action. A same-attempt retry returns the same outcome and the same **external delivery reference**; it never dispatches a second courier or sends a second handover.
- A request and a cancellation racing on the same batch resolve in server commit order. Cancellation before the request means no request is sent; request before cancellation means the cancellation is sent for that external delivery. There is no silent dual success.
- Provider retries use the same idempotency identity as the original attempt. A provider timeout does not create a second logical delivery; the platform records the attempt and retries under the same identity.
- Provider state is **not** live inbound truth in stage 1. The handoff screen shows the platform's last known sync state; the provider's own app remains authoritative for pickup and last mile.

### 3.9 Stock, inbox, and other live domains

- Stock movement, availability (including day-of sold-out), inbox contents, and every other domain record shown on a live surface update under the same live and conflict rules: observers see server truth; racing writers hit stale-action, lifecycle, or same-attempt replay as the act requires.
- Marking an inbox entry read, hiding it, or setting a good **Manually unavailable** or **Available** again is a natural repeat: doing it twice leaves the same state and does not send a second lasting side effect.
- Noisy notification triggers keep the cooldown and repeat-suppression the notifications subject already defines; this subject does not replace that catalogue.

---

## 4. Roles and entitlements

This subject adds **no new capabilities**. Who may open, send, pay, void, fulfil, or manage a record stays with access-and-permissions and the owning subject.

| Base access layer | What this subject adds |
| --- | --- |
| **Customer** | Sees entitled Customer live surfaces (order status, basket in their ordering session, inbox, public browse). Conflict and disconnect outcomes apply to their attempts. |
| **Employee** / **Supervisor** | Sees entitled Service live surfaces. Stale, lifecycle, and disconnect outcomes are shown to the **actor** who attempted the blocked action. |
| **Manager** / **Admin** | Same live and conflict rules on every surface they are entitled to, including Manage. |
| **Superadmin** | Console screens they may open are live surfaces under the same rules. |

| Outcome | Who sees it |
| --- | --- |
| Stale action, lifecycle block, disconnect write-block | The actor who attempted the mutation |
| Live update of a change | Every entitled open screen watching that record |
