# Business goods

> **About this document.** This is the **target-state source of truth** for the business goods a venue sells in Project Imperium. It is written for two readers: AI agents that build the product and engineers onboarding onto it. It describes business goods as they are *meant to be* — capabilities are stated as commitments, without built/planned tags. It is self-contained: it links to no other document.

---

## 1. Scope

This subject covers the **sellable menu item**: what a venue offers for sale, how each item is composed, priced, categorised, described, and made available, and how its cost and allergens are derived. It owns:

- the good's **identity** — name, keyword, main category and subcategory, description, and images;
- the **kinds of business good** — simple items, recipe-based items, and combos / set menus;
- the **components** a good is built from — its ingredients and, for a combo, its members — including which ingredients are **modifiable**;
- the **choice groups** a good offers (for example `Doneness`);
- the good's **derived cost** and **derived allergens**;
- **guest-facing allergen display** and **allergen menu filtering** (what is shown and what the filter hides);
- the good's **selling price**;
- the good's **on-menu state** and **availability state**, including the day-of **86 / sold-out** rules shared by POS and customer surfaces;
- the good's **preparation time**;
- the **add-on list**; and
- the good's **deletion**.

It deliberately does **not** cover:

- the **supplier good** — the purchasable item, its unit of stock, purchase unit, price math, budget impact, its own allergens, par level and minimum required, in-use state and deletion belong to the supplier-goods subject. A business good is built from supplier goods, but owns neither those goods nor their prices.
- **stock on hand and counting** — the system count, physical counts, deviation, variance and monthly close belong to the inventories subject. This subject only *reads* the stock a component needs before a good can be sold; it never counts stock.
- **buying and receiving** — the purchase record, its lines, and the inventory increment on receipt belong to the purchases subject.
- **ordering, billing and fulfilment** — the order lifecycle, how an add-on, a **`No` removal**, or a **choice** is attached to an order at the till, **guest allergen flags** on an order, and the service surfaces belong to the orders and order-flow subjects; billing and settlement belong to the payments-and-tax subject. This subject defines the sellable item those orders point at and how the menu filter behaves; order-flow places when staff or guests use the filter on a journey.
- **promotions** — the discount rules and their scoping belong to the promotions subject. This subject owns the **menu subcategories** a promotion may target and the rule that a discount lands on the **main good**, never on an add-on.
- the **business**, its **currency**, and its **tax rates** — the business and payments-and-tax subjects own them. A good prices in the single currency of its business and carries a **tax category**; the **rates** behind that category, and how tax is computed on a sale, belong to the payments-and-tax subject.
- **targets, margins, and reports** — the business-metrics and business-reports subjects own them. This subject carries no margin, markup, or cost target.
- **printers and kitchen routing** — the printers-and-screens subject owns routing a good's ticket by category and how allergen flags appear on prep tickets and screens.
- **notifications** — the notifications subject owns alert delivery.
- **age floors and marketing consent** — the privacy, consent, and DSAR subject. This subject only supplies the **Alcoholic drinks** tax category as the catalogue signal those rules use.
- **full alcohol / age-assurance service compliance** (ID-at-table, ID-at-delivery, per-country packs) — deferred to a future **alcohol and age-assurance service compliance** subject; stage 1 keeps only the privacy age floors and this subject's tax-category signal.
- **menu content languages** beyond the product UI languages (English and Spanish) — deferred to a future **menu localisation** subject. Stage 1 keeps a single authored language per name, description, and other business-authored menu text; Project Imperium does not keep or serve menu text in more than one language, and does not translate it.

---

## 2. Domain model and vocabulary

### Entities

- **Business good** — a **sellable menu item**. A business good belongs to **exactly one Business** and is **never shared across venues**; another venue's menu is invisible to it. Every business good is built from **components**, from which its **cost** and **allergens** are derived. It carries its own name, keyword, category and subcategory, description, images, selling price, availability, preparation time, **tax category**, and the **choice groups** it offers.

### The kinds of business good

- **Simple item** — a business good with **one supplier-good component**: an item the venue buys and resells as it is ("a coke"). Its cost and allergens are the supplier good's.
- **Recipe-based item** — a business good with **one or more supplier-good components**: an item the venue makes from ingredients. Its cost is the sum of its ingredients' costs and its allergens are their union.
- **Combo / set menu** — a business good whose components are **member business goods**: a predefined group sold together ("a cheeseburger, fries, and a coke"). It has its **own selling price**; its cost and allergens are derived from its members.

A good is exactly **one** of these kinds, determined by its components — never declared by hand and never more than one.

### Terms this subject introduces

- **Component** — a part a business good is built from, together with the quantity needed. A component is a **supplier good** for a simple or recipe-based item, or a **member business good** for a combo.
- **Ingredient** — a supplier good used as a component of a simple or recipe-based item, with the quantity the item needs and the measurement unit it is expressed in.
- **Member** — a business good used as a component of a combo, with the quantity the combo includes. A combo's members are **business goods only**; a member may never itself be a combo.
- **Modifiable ingredient** — an **ingredient line** on a recipe-based good that the venue marks as removable with a **`No`** selection at order time. The flag is stored on the component line when the good is created or edited. A simple item has none. A combo inherits the flags of its member goods.
- **Choice group** — a venue-defined, reusable group of labels a good offers at order time (for example `Doneness`: rare, medium rare, medium, medium well, well done). A group is **single-select** and may be **required** or **optional**. A choice has **no** price, cost, inventory, allergen, or preparation-time effect. A good may offer several groups; a combo inherits its members' groups and may also define its own.
- **Choice** — one label inside a choice group, selected on an order line.
- **Derived cost** — the good's cost to the business, computed **live** from its components' current prices and summed up the chain. It is **read-only** and never entered by hand.
- **Selling price** — what the venue charges for the good, set freely by the venue in the **business currency**. It is **tax-inclusive**: it already contains the good's tax, which the payments-and-tax subject draws out.
- **Tax category** — the category a good is taxed under, chosen from the **goods tax categories** the payments-and-tax subject owns (Food, Non-alcoholic drinks, Alcoholic drinks, Merchandise, Tobacco — never **Tip**, which rates tips alone). Every good maps to exactly one. Gift-card funding is not a business good. The **Alcoholic drinks** category is also the **signal** for the self-channel alcohol age gate owned by the privacy, consent, and DSAR subject and enforced on self-service journeys by the order-flow subject.
- **On menu** — the good is part of the venue's sellable menu.
- **Availability state** — whether the good can be ordered right now: **Available**, **Sold out**, or **Manually unavailable**. The same three states and labels apply on POS and on every customer catalogue surface.
- **Allergen menu filter** — a selection of one or more allergens from the **canonical allergen set**. While active, the menu (including the add-on list offered on an order) **hides** goods whose **derived allergens** intersect that selection. The filter does not change what a good contains; it only narrows what may be chosen.
- **Preparation time** — the minutes the kitchen or bar needs to prepare the good.
- **Main category** — the good's place on the menu, chosen from the platform's sellable categories: **Food**, **Beverage**, **Set Menu**, **Merchandise**, and **Other**.
- **Subcategory** — a node in the venue's **subcategory tree** beneath a main category. The platform seeds a **default tree** for each main category and the venue may add its own nodes at any depth; a good belongs to exactly one subcategory, and a subcategory covers everything at or beneath it.
- **Add-on** — a business good **flagged as an add-on**: sold alongside a main good, but never on its own.
- **Keyword** — a short search term for finding the good.

The **Business**, the **Supplier good**, and the **Unit of stock** are established terms; this subject does not redefine them. Throughout this document, "item" means a business good.

---

## 3. Capabilities

### 3.1 The good's identity

A business keeps its own menu of business goods.

- Every good carries a **name** (required), a **keyword** (required — a short search term for finding it), a **main category** (required, from the platform's sellable categories), a **subcategory** (required, a node in that category's subcategory tree), a **tax category** (required, from the goods tax categories the payments-and-tax subject owns), an optional **description**, and up to **three optional images**.
- Within its business, a good's **name is unique among active goods**; the same name may repeat across different venues.
- A good is **created complete**: its name, keyword, category and subcategory, components, selling price, and preparation time are all present at creation. There is **no draft**.
- A business good is part of the venue's **internal menu configuration**; what a customer sees of it is limited to its public details (§4).

### 3.2 Kinds and components

- A good's kind is carried by its components: a **simple item** is a single supplier good **resold as bought**; a **recipe-based item** is **prepared** by the venue from **one or more** ingredients; a **combo** is a group of **one or more** member business goods. A good is exactly one kind, and it cannot mix ingredients and members.
- Every good has **at least one component** — it is always built from supplier goods, either directly or through members.
- A **component carries a quantity**. An **ingredient** also carries the measurement unit the recipe expresses it in; that unit may differ from the supplier good's own unit of stock where the units are compatible, and Project Imperium converts between them.
- A **combo's members are business goods**, each simple or recipe-based. A member may **never** be a combo, so combos are **one level deep** — there are no combos of combos.
- A supplier good sold on its own inside a group is represented by its own **simple item**; a combo never points straight at a supplier good.
- **Variants are separate goods.** Project Imperium carries no size or portion variant: a different size is its own business good with its own components and selling price (a small fries and a large fries are two goods).

#### 3.2.1 Modifiable ingredients and choice groups

- A **recipe-based item** may mark any of its **ingredient lines** as **modifiable**. The flag is stored on the component line when the good is created and may be edited later by managers and above. A **simple item** has no modifiable ingredients. A **combo** inherits the flags of its member goods; the combo itself carries no separate ingredient line.
- Only a flagged ingredient may be removed with a **`No`** selection at order time. The order subject owns the selection; this subject owns which ingredients can be selected.
- Removing an ingredient **never changes the good's selling price, derived cost, derived allergens, or preparation time** here. The order subject records the reduced cost and inventory effect of that sold line (ADR-0014). The good's **derived cost** remains the full recipe. A guest or staff **`No` selection alone** never makes a **Sold out** good orderable. The only path that keeps selling when an ingredient is short is a **manager-approved ingredient shortfall exemption** (§3.7), which is not a guest `No`.
- **Choice groups** are configuration, not add-ons. The venue builds a reusable **choice group** with its choices, marks it **required** or **optional**, and assigns it to goods. A good may offer several groups; a combo inherits its members' groups and may define its own.
- A **choice** is a label only. It has **no** price, cost, inventory, allergen, or preparation-time effect. It is not a supplier good, not a component, and not an add-on.
- **Add-ons remain priced goods** on the venue-wide add-on list. “Extra cheese” is an add-on; “no cheese” is a `No` removal; “medium rare” is a choice. The three are not interchangeable.

### 3.3 Derived cost

- A good's **cost** is the sum of its components' costs:
  - a **simple item's** cost is its supplier good's current price, for the quantity it uses;
  - a **recipe-based item's** cost is the sum of its ingredients' costs, at each supplier good's current price and the quantity the recipe uses;
  - a **combo's** cost is the sum of its members' **derived costs**, at the quantity the combo includes.
- Cost is **derived and read-only** — the venue never enters it, and a client never sets it.
- Cost is **live**: when a supplier good's price changes, the cost of every good made from it updates; when a member's cost changes, every combo containing it updates. A good always reflects **today's** prices and never a stale snapshot.
- The good carries **one current cost** and **no cost history**; historical prices live on the purchase records made with the supplier goods.
- The **derived cost here is the full recipe**. When an order line removes a modifiable ingredient with **`No`**, the orders subject records that sold line's **reduced cost** and inventory use (ADR-0014); the good's own derived cost does not change.

### 3.4 Selling price

- The venue sets each good's **selling price** freely, in the **business currency**. The price is **tax-inclusive**: it already contains the good's tax, which the payments-and-tax subject draws out. A price may sit above, at, or below cost — the venue decides.
- There is **no suggested price, no desired margin or markup, and no cost target** anywhere in this subject. Project Imperium shows the venue the **derived cost** and the venue chooses what to charge.
- The good carries **one current selling price** and **no price history**.

### 3.5 Allergens

- A good's **allergens are derived** from its components, drawn from the platform's **canonical allergen set** — the EU Annex II fourteen (Gluten, Crustaceans, Eggs, Fish, Peanuts, Soybeans, Milk, Nuts, Celery, Mustard, Sesame, Sulphur dioxide, Lupin, and Molluscs):
  - a **simple item** presents its supplier good's allergens;
  - a **recipe-based item** presents the union of its ingredients' allergens;
  - a **combo** presents the union of its members' allergens, rolled up through them.
- The venue **never enters or edits** allergens on the business good; they are **live**, following the supplier goods they originate from. Each supplier good owns its own declaration; this subject only presents the union.
- Stage 1 models **declared contains** only. There is **no** “may contain”, precautionary labelling, cross-contamination guarantee, or allergen outside the canonical set.
- An order-time **`No` removal** never changes a good's derived allergens or guest-facing allergen list. Removing cheese does **not** remove Milk from the display. This is a deliberate conservative rule: a removal request is not an allergy guarantee (ADR-0014).

#### Guest-facing display

- Every **guest-facing catalogue surface** — browse, item detail, and basket or checkout lines on self-channels — shows the good's **derived allergens** as a plain list from that set.
- A good with **no** derived allergens shows an explicit **none / no declared allergens** state. Silence is not allowed.
- Guests may use an **allergen menu filter** on those surfaces: selecting allergens hides goods (and, when choosing add-ons, matching add-ons) whose derived allergens intersect the selection. Clearing the filter restores the full on-menu view under ordinary availability rules.
- What a dish contains remains this subject's concern; how a journey stamps **guest allergen flags** on an order when a filter is active belongs to the orders and order-flow subjects.

#### Staff menu filter

- On the staff POS, the same **allergen menu filter** is available as a tool (the journey places an **Allergen** control — order-flow). While staff have allergens selected, the POS menu **and the add-ons offered on an order** hide goods whose derived allergens intersect that selection — automatically, with no separate add-on configuration.
- With **no** allergens selected, the menu behaves normally (subject only to on-menu and availability).
- The filter never invents allergens on a good; it only hides goods that already declare them.

### 3.6 On menu

- **On menu** is the venue's decision that a good is part of its sellable menu at all.
- An **off-menu** good is **hidden** from customers and from ordinary staff ordering, and cannot be ordered, but it is kept, priced, and composed — the venue can bring it back later.
- On-menu is independent of availability: a good may be on the menu but not orderable right now.

### 3.7 Availability

Every good carries an availability state of **Available**, **Sold out**, or **Manually unavailable**. The same states and labels appear on **POS and every customer catalogue surface** — one rule for the venue.

- **Available** — the good can be ordered.
- **Sold out** — the good cannot be ordered because a manager **confirmed** a stock-driven shortfall (§3.7.1), or because a **combo member** is itself sold out or manually unavailable (member roll-up is live).
- **Manually unavailable** — set by a manager or an employee holding the capability, to take a dish off sale by hand ("86 the burger") even when Project Imperium would consider it available. It sticks until a human clears it **or** until the **start of the next work day** (the business-local calendar day in the venue's timezone — the same **work day** notion the sales-reports subject uses), when it is cleared automatically. Floor **86** is this switch; it is separate from the stock-shortfall confirmation.
- A manager — or an employee holding the capability — may clear **Manually unavailable** and return the good to **Available** when no confirmed Sold out and no blocking member state apply. Clearing 86 never overrides a confirmed **Sold out**.
- Setting or clearing **Manually unavailable** is a **natural repeat**: doing it twice leaves the same availability state.
- An on-menu good that is **Sold out** or **Manually unavailable** remains **visible** on POS and customer surfaces, **labelled** with that state, and **cannot be ordered**. Only **off-menu** goods are hidden.
- Order-flow blocks send or pay when a draft or basket line's good is no longer orderable (stale line after a live flip). Live push of availability belongs to the realtime-and-concurrency subject.

#### 3.7.1 Stock shortfall and manager confirmation

Project Imperium does **not** silently flip a good to **Sold out** when an ingredient's supplier good is deleted or has **insufficient stock on hand** for the quantity needed. Service must keep running until a manager decides.

- When inventory (or a deleted / missing supplier-good component) means a recipe ingredient can no longer cover the goods that use it, those goods **stay Available** and Project Imperium raises a **stock-shortfall confirmation** to the venue's **managers on duty**, falling back to all manager-layer users when none are on duty (notifications subject). Detection belongs here; delivery of the alert belongs to notifications.
- The confirmation is an **in-app Warning** with actions, not a blocking POS modal for every cashier:
  - **Confirm sold out** — always offered. The affected goods become **Sold out** and cannot be ordered until stock or the component recovers (Sold out then returns to **Available** when components allow, unless still **Manually unavailable**).
  - **Keep selling without this ingredient** — offered only when the shortfall is a **recipe ingredient** (including an ingredient on a combo member), not when a **simple item**'s sole supplier good is itself short or missing. Affected goods stay **Available**. Until stock recovers or a manager revokes the exemption, every new sale of those goods is treated as a standing omit of that ingredient for **inventory and recorded cost** (same economics as a `No` removal on the orders subject; selling price and allergens unchanged). This is a **manager-approved ingredient shortfall exemption**, not a guest `No`, and it does **not** require the ingredient to be marked modifiable. Prep surfaces show the omission. This path amends the ordinary rule that a `No` alone never changes availability (ADR-0014).
- For a **simple item** whose only supplier good is short or missing, the confirmation offers **Confirm sold out** only; the good still stays **Available** until that confirm.
- When stock or the component **recovers**, any pending confirmation clears, any active shortfall exemption clears, and a confirmed **Sold out** returns to **Available** when no blocking member state remains — **Manually unavailable** is never cleared by stock recovery.
- **Confirm sold out**, **Keep selling without this ingredient**, and **revoking** an exemption are **audited** controlled acts (who, what, when) through the audit-trail rail. Floor **86** stays on its own path.
- A guest or staff **`No` on a single order** still never turns a **Sold out** good back to orderable.
- **Combo member** sold out or manually unavailable still rolls up live onto the combo without this confirmation prompt; the prompt covers **ingredient / supplier-good shortfalls** on the goods that use them.
- Ordinary low-stock and negative-stock alerts remain separate catalogue events; this confirmation is the decision gate before stock-driven **Sold out**.

### 3.8 Add-ons

- **Add-ons are a single list for the venue** — not configured per main good. A manager flags an ordinary business good as an add-on, and it is then offered **alongside every sellable good**, combos included.
- An add-on is a **normal business good**: it has its own name, category, components, **derived cost**, **selling price**, preparation time, and **availability**, and it is **never sold on its own**.
- An add-on can be sold out or 86'd like any other good; its state follows the same rules and is **live**.
- A **promotion applies to the main good only** and never to an add-on line.
- Because the list is global, removing a main good from the menu never leaves a dangling add-on configuration.
- An add-on is **not** a choice group and **not** a modifiable ingredient. It is a priced good, so it changes the amount charged and the inventory; a choice is a label only, and a `No` removal reduces cost and inventory without changing the price.

### 3.9 Categories and menu groups

- Every good carries a **main category** from the platform's sellable categories — **Food, Beverage, Set Menu, Merchandise, Other** — and belongs to exactly one **subcategory** node in that category's subcategory tree.
- The venue's menu is organized as a **subcategory tree** beneath each main category. The first read of the tree for a business seeds a **default tree** per main category (one level under the category) and a later read keeps those nodes. The venue may add its own nodes at any depth under that category; a subcategory covers everything at or beneath it, which is the scope a promotion targets.
- A manager may add a node under a main category or under any existing node in that same business and main category. The label is unique among active siblings; the same label may appear under a different parent. Reparenting is not offered.
- A manager may rename or soft-delete a node they added. Seeded nodes keep their platform labels and stay even when unused. A venue-added node may be deleted only when it has no active child and no active business good whose subcategory is that node; the refusal names what still uses it. Another venue's tree is invisible.
- Combos normally carry the **Set Menu** category, since a combo is its own menu group option; the category is otherwise the venue's choice and independent of the good's kind.
- Category is used to place a good on the menu and to route its ticket for printing; the printers-and-screens subject owns that routing.

### 3.10 Preparation time

- Every good carries a **preparation time**, **required at creation**, in minutes — the time the kitchen or bar needs to prepare it.
- It is editable later by managers and above, and feeds the venue's fulfilment and delivery timing.
- A **choice** or a **`No` removal** does **not** change the preparation time or the ticket deadline.

### 3.11 Deletion

- A good is **soft-deleted**: the record is retained and marked deleted, never hard-removed, and may be reactivated; uniqueness is enforced among active goods.
- A good may be **deleted only when nothing live points at it**:
  - no **open order** uses it (as a main good or as an add-on);
  - it is not a **member of a combo**.
  If either holds, deletion is **blocked** and the venue is told what to clear first.
- A **promotion never blocks deletion**: a promotion targets a subcategory, not a good, so a good may be deleted while a promotion covers it, and the promotion simply stops covering what is gone.
- Being on the **global add-on list does not block deletion**: deleting such a good simply removes it from the list.
- A **choice group** may be soft-deleted only when no active good assigns it; otherwise deletion is blocked and the venue is told which goods still use it. Past orders keep their chosen labels as history.
- Deleting a good removes it from the menu and from selection; its **past orders and reports remain as history**.
- Deleting a good the venue will never sell again is a **deliberate act**, distinct from merely taking it off the menu.
- Creating, deleting, and reactivating a good, choice group, or subcategory is a **same-attempt** act: a retry of that one act returns the same catalogue outcome and never creates a second record.

### 3.12 Everything derived is live

Cost and allergens are **never stored snapshots**. A change anywhere in the chain — a supplier good's price or stock declaration, a component added or removed — is reflected in every affected business good at once. **Availability** is live for member roll-up and for clearing when stock recovers after a confirmed Sold out or shortfall exemption, but a stock shortfall on an ingredient does **not** flip Sold out by itself: it stays Available until a manager confirms Sold out or keeps selling under a shortfall exemption (§3.7.1). The menu stays truthful about cost and contents in real time; day-of stop-sell for short ingredients is a deliberate manager act so service is not interrupted by every missing pinch of salt.

---

## 4. Roles and entitlements

Business goods are menu configuration. Customers see only what is published and orderable; the venue's staff see the menu; only managers and above see the internal economics.

### Base access layers

| Layer | Business-good powers |
| --- | --- |
| **Customer** | Sees **on-menu** goods with public details (name, images, description, category, selling price, **derived allergens**, preparation time, **choice groups**, and **availability state**). Sees sold-out and manually unavailable on-menu goods labelled and not orderable. Never sees off-menu goods, and never cost. May use the **allergen menu filter**. |
| **Employee** | Sees the on-menu catalogue with availability states; may use the **allergen menu filter** on the POS; may select a **`No` removal** or a **choice** where the good offers it; may mark a good **manually unavailable** and clear the mark if granted the capability, subject to the component rule. Never sees cost. |
| **Supervisor** | Same as employee for menu view, filter, modifiers, and 86 (capability required for manual unavailability unless granted). Never sees cost; does not author the menu. |
| **Manager** | Creates, edits, prices, and deletes goods; composes recipes and combos; sets categories, images, keyword, description, and preparation time; flags **modifiable ingredients**; creates and assigns **choice groups**; flags add-ons; marks goods on or off menu; manages availability including **Confirm sold out** and **Keep selling without this ingredient** on stock-shortfall confirmations. Sees cost. |
| **Admin/owner** | Everything a manager can do, plus full venue control. |
| **Superadmin** | None. The platform operator never manages a venue's menu. |

### Who can do what

| Activity | Who |
| --- | --- |
| Create, edit, and delete a business good | Managers and above |
| Compose a recipe or a combo | Managers and above |
| Mark a recipe ingredient **modifiable** | Managers and above |
| Create, edit, assign, or delete a **choice group** | Managers and above |
| Select a **`No` removal** or a **choice** while ordering | Staff on the tab; customers on self-service channels |
| Author the subcategory tree (add, rename, delete venue-added nodes) | Managers and above |
| Set the selling price, category, subcategory, tax category, keyword, description, images, and preparation time | Managers and above |
| Put a good on or off the menu | Managers and above |
| Flag a good as an add-on | Managers and above |
| Mark a good manually unavailable, and clear the mark | Managers and above; employees or supervisors holding the capability |
| Confirm sold out or keep selling without a short ingredient (stock-shortfall confirmation) | Managers on duty; all manager-layer users when none are on duty |
| View cost and derived values | Managers and above |
| View the on-menu catalogue (including labelled unavailable goods) | Employees, supervisors, and customers |
| Use the allergen menu filter | Customers on guest surfaces; staff on the staff tab |
| View another venue's menu | No one — menus are private to their business |

Menu authoring sits with the managers who run the kitchen and the menu; the frontline 86 switch and allergen filter sit with the staff on the floor, bounded by what the components and declarations actually allow.
