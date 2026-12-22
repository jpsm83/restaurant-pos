# Users

> **About this document.** This is the **target-state source of truth** for the global identity model in Project Imperium — the user as customer, ownership, mode eligibility, credentials, sessions, account lifecycle, and **favorites**. It is written for two readers: AI agents that build the product and engineers onboarding onto it. It describes the global identity model as it is *meant to be* — capabilities are stated as commitments, without built/planned tags. It is self-contained: it links to no other document.

---

## 1. Scope

This subject covers **who a person is as a global identity and customer**, and the identity-level rules that sit above venue membership:

- the global **User** — one per person, the holder of every sign-in credential and of **client** personal detail;
- **business ownership** — the **Owner** account that holds one or more **Companies**, each owning its **Business** identities, and the transfer of a business between users;
- the **mode eligibility rule** — when a signed-in user may work in **customer** or **business** mode (exactly two modes), consuming effective layer from the access-and-permissions subject;
- **credentials and email** — sign-up and sign-in with email and password or Google, verification, sign-in confirmation, email change, and the business contact email;
- **sessions** (access token, refresh session, revoke on credential change), and the **account lifecycle** — pending deletion, soft delete, and reactivation;
- **favorites** — the venues a customer saves for quick access;
- that creating a User requires accepting the **privacy notice** and account terms, and that **birth date** gates marketing consent and self-channel alcohol under the privacy, consent, and DSAR subject.

It deliberately does **not** cover:

- **base access layers**, **effective layer**, **layer override**, the **job-role → layer map**, the **per-user capability** mechanism and catalogue, and the **assignment UI** — the access-and-permissions subject owns those. This subject only consumes effective layer for mode eligibility.
- the **Employee** membership — job roles, employment status, tenure, contract, pay, vacation, tax and national identifiers, documents, hire, terminate, and rehire. The **User** holds only client/global identity; **all employee data lives on the membership**. The employees subject owns that record. This subject names the membership only as the path into a tenant and as input to mode eligibility.
- the **navigation surfaces** — the public customer chrome, the **Customer | Business** mode toggle, the **Service** / **Manage** left menu inside business mode, the global account area, guards, and canonical destinations. This subject states the eligibility *rule*; the user-navigation subject owns the surfaces that enforce it. Favorites appear on customer surfaces those subjects own; this subject owns the preference itself.
- **attendance mechanics** — daily attendance QR scan-in, staff sign-out, breaks, and lateness. This subject states the business-mode eligibility *consequence*; the schedules subject owns the planned schedule, and the time-control subject owns attendance.
- **transactional email delivery** — templates, retry, cooldown. This subject states which messages are sent; the emails subject owns how they are delivered.
- **ratings and comments** — venue reviews after a closed sales instance belong to the ratings-and-comments subject. Favorites are bookmarks, not feedback.
- **which venues are live and discoverable** — the business subject owns go-live, offline, and discovery fields. This subject only allows favoriting venues that are live.
- the **superadmin console's** authentication realm, which is separate and belongs to the superadmin subject.
- **marketing consent**, customer data export (DSAR), age floors, and the full privacy product rules — the privacy, consent, and DSAR subject. This subject holds birth date, language preference, and theme preference on the User and states the accept-to-create and birth-date gate hooks those rules need.
- **staff multi-session peer rules**, personal or venue-provided staff devices with **one User per browser session**, and the exclusion of shared login, PIN, quick-switch, and in-app lock identity — the staff-sessions subject. This subject still owns issuing and revoking access and refresh sessions.

---

## 2. Domain model and vocabulary

### Entities

- **User** — a person's global identity. One per person, platform-wide and tenant-free. The sole holder of sign-in credentials (a password and, optionally, a linked **Google identity**), **client** personal details, preferences (including **favorites**), the notification inbox, and order history. **Every user is a customer.** The User does **not** carry employment fields.
- **Favorite** — a customer's saved bookmark of exactly one **live Business**, held on that customer's **User**. At most one favorite exists per user per business.
- **Owner** — the portfolio account for a user who owns businesses. One per user, created or updated when that user registers a business. Holds the **Companies** it controls, the **subscription**, and the **commission terms**. Every Owner holds **at least one Company**.
- **Company** — the **tax entity** owned by exactly one **Owner**: a group of one or more **Businesses** run as one legal unit. It holds the **tax number** and the **legal name** of that taxpayer. Stock moves only within a Company. Every Company holds **at least one Business**.
- **Employee** — a person's membership in one business (owned in full by the employees subject). The only way a user joins a tenant.
- **Business** — the tenant, one venue (owned by exactly one user through that user's **Owner** and belonging to exactly one **Company**). Carries its own public profile and **contact email**, but holds **no credentials** of its own.

Membership is one-to-many on both sides — one user may hold a membership per business, and one business holds many memberships:

```
User ──< Employee >── Business          (membership: the only path into a tenant; employees subject)
User ──1 Owner ──< Company ──< Business  (ownership: exactly one owning user per business)
```

### Terms this subject introduces

- **Mode** — whether a signed-in user is in the **customer** or **business** app. Exactly two modes; there is no separate employee mode. The person may switch during the session via the mode toggle when eligible. Floor work and administration are **left-menu headers inside business mode** (Service and Manage), owned by the user-navigation subject — not additional modes. The account area is global and mode-agnostic.
- **Sign-in email** — the email credential on the **User**. Distinct from a business's contact email.
- **Google sign-in** — signing in or signing up with a Google account. Project Imperium verifies the Google account before trusting it.
- **Google identity** — the verified Google account linked to exactly one active **User**, used as an alternate sign-in credential. It never represents a second User.
- **Business contact email** — a business's own verified email, used for venue messages and receipts. Never a credential.
- **Pending deletion** — the account state during the cancellation window between a user's deletion request and the soft delete that follows it.
- **Reactivation** — restoring a soft-deleted account, which always requires confirmation through the sign-in email.

**Base access layer**, **effective layer**, **per-user capability**, and related access vocabulary are owned by the access-and-permissions subject. **Job role** is introduced and owned by the employees subject. Terms reused rather than redefined here for favorites: **Business**, **live** venue, and **discovery**.

---

## 3. Capabilities

### 3.1 One identity, one login

Project Imperium stores **one user per person**, and that user is the single holder of the person's sign-in credentials. A person never ends up with two accounts for the same identity. Sign-in and sign-up each offer the same two methods — **email and password** and **Google sign-in** — and both methods resolve to the same User. The Customer app is usable **without** signing in for public browse and for assembling an order; after authenticating, the person remains on the Customer surface and §3.7 governs when they may enter business mode.

### 3.2 Every user is a customer

Creating a user grants the **customer identity unconditionally**. There is no business-only account and no way for a person to surrender customer access. Customer mode is always available. Visitors who never sign in still use the public Customer surface; once signed in, a user with no eligible business access simply has no Business side on the mode toggle.

### 3.3 Business ownership and the owner

A **business is owned by exactly one user**. When a user registers a business, Project Imperium **creates or updates that user's Owner** account, which holds the Companies it controls, the subscription, and the commission terms.

- A user may **own many businesses**; each owned venue is its own **Business**, and each Business belongs to exactly one **Company** — the tax entity grouping the venues run as one legal unit. A user adding a venue chooses whether it **joins an existing Company** or **forms a new one**.
- An Owner always has **at least one Company**, and each Company always has **at least one Business**. The first venue creates both; Project Imperium never leaves an Owner without a Company or a Company without a venue.
- **Same taxpayer, several venues** — join an existing Company (shared tax number and legal name; stock may transfer). **Separate taxpayers** — form a new Company (its own tax number and legal name; no stock transfer across Companies).
- An Owner's portfolio is **one country**: every owned Business shares that country (and thus the same currency). Cross-border venues under one Owner are not allowed.
- Forming a **new Company** (first venue, or a later venue as a separate taxpayer) creates that Company's **legal name** and **tax number** fields. They may be filled then or later on the Company (Owner chrome **Company** destination); both are required before any venue in that Company may go live (business subject). Joining an **existing** Company reuses that Company's legal name and tax number — the new venue does not invent a second tax identity.
- The Company's **legal name** and **tax number** are edited only on the Company (Owner chrome); venue shopfront fields stay on each Business (business subject). Uniqueness of tax number and of legal name is enforced **among active Companies in the same country**.
- A user may simultaneously **own some venues and be an ordinary employee at others**.
- Registration **does not** create an **Employee** membership for the Owner. The registrant becomes the **Owner** and gains **Owner access** at that venue immediately (full control of whatever the **plan entitles** — access-and-permissions and monetization). An Owner becomes an Employee at a venue only if they later **join the workforce** there (employees subject) — for tax, schedule, payroll, and duty attribution as staff.
- **Ownership can be transferred** from one user to another; the **Owner** accounts, their Companies, and their business lists follow the transfer.

### 3.4 Workforce membership vs Owner access

A user joins a venue's **workforce** only through an **Employee** membership. This subject does **not** own the membership's fields or lifecycle — the employees subject does.

- A user holds **at most one membership per business**, and may hold **many across businesses**.
- The membership is the **authoritative workforce link**; a **User** never embeds employment data.
- **Termination** ends access through that membership but leaves the user and their customer identity intact (employees subject).
- **Owner access** is separate: the owning User may use Business at every owned venue **without** a membership, with **admin-equivalent** powers limited by **plan entitlements** and feature flags. Hired staff always use memberships. On **Free**, employees / schedules / time control are off and the creation quota is **zero** Active memberships — **only the Owner User** may use Business at that venue (monetization; plan quotas and data retention).

### 3.5 Access layers and capabilities (consumed here)

Venue **base access layers**, **effective layer** (including per-shift resolution), **layer override**, **job-role → layer defaults**, and **per-user capabilities** belong to the access-and-permissions subject. This subject only needs those facts for **mode eligibility** (§3.6) and to state that **customer** access is always available to every user. A **Suspended** membership blocks business-app access until cleared (employees subject); layer resolution alone does not reopen it. **Owner access without membership** is treated as admin-equivalent eligibility for owned venues (still entitlement-bounded).

### 3.6 Mode eligibility (Customer | Business)

There is **one login** and **exactly two modes**: **customer** and **business**. There is no third “employee” mode — Service (floor/POS) and Manage (administration) are left-menu headers **inside** business mode, owned by the user-navigation subject. Self-only destinations live on the global account area, not in the business left menu.

- The **Customer** app is the default public surface. Sign-in is not required to browse or to build an order basket. After sign-in, the person **stays in customer mode** unless they switch.
- When the signed-in user has **eligible business access**, a **Customer | Business** toggle is available in the chrome. They may switch mode during the session; each switch re-checks eligibility. The active mode is recorded so guards can enforce it.
- A user with **only customer access** never sees the Business side of the toggle.
- **Business mode** is available when the user is eligible. Eligibility:
  - **Owning user** at an owned venue (**Owner access**, with or without a membership): may use Business **always** for that venue (unless the Owner account or business is otherwise blocked — freeze, soft-delete). Not schedule-gated. Plan entitlements still hide features the plan does not unlock.
  - **Employee** or **supervisor** effective layer (membership): a **planned working shift** whose **entry window** is open — from **10 minutes before** planned start until **2 hours after** planned start — and the membership is not **Suspended** or **Terminated**. Outside that window with no open attendance session, Business is unavailable until a manager reschedules them. An open shift session still allows re-entry without scanning again.
  - **Manager** or **admin** effective layer via membership: may use Business **scheduled or not** (unless Suspended or Terminated).
- While a manager- or admin-membership person has an **open shift session** whose job role resolves to **employee** or **supervisor**, chrome and powers follow that session's effective layer; when they are **not** on an open shift session, standing eligibility and chrome return to their membership manager/admin (or Owner access). The access-and-permissions subject owns this flip.
- Opening business mode is **not** on duty (time-control subject). On Free, time control is off; the Owner operates without scan-in.
- There is **no** late-approval step on the schedule for business-mode access. Late scan-in approval belongs to time-control (paid plans with attendance).
- **Customer mode is always available** to every signed-in user.
- **Identity gates (not modes).** Favorites, inbox, order history, and other User-owned preferences require a signed-in User. Customer ordering may proceed as a guest until **payment** is requested; at payment (and at those account-bound actions) Project Imperium requires **sign-in or sign-up**, preserving the open basket. The user-navigation and order-flow subjects own how that gate is presented.
- **Owner-operator attribution.** When the acting person has **no** Employee membership (typical Free Owner, or paid Owner who has not joined the workforce), orders, payments, and related ops attribute to that **User as Owner-operator**. Employee cash-out and time-control do not apply until a real membership exists. Peer multi-session across devices remains allowed for that User (staff-sessions subject).

This subject owns the eligibility **rule**; the access-and-permissions subject owns layer meaning; the user-navigation subject owns the chrome toggle, left menu, guards, and destinations.

### 3.7 Sign-in methods, verification, and email change

A person signs in or signs up with **email and password**, with **Google sign-in**, or with both when both are linked to the same User. A Google sign-in is an alternate credential, never a second account.

The **User** owns the sign-in email, an optional password, an optional **Google identity**, and a **single canonical email-verified flag**.

- **Sign-up with email and password** sends a **verification email**. The account is usable before verification, but the flag drives in-app prompts.
- Sign-up is a **same-attempt** act: a retry of that one sign-up returns the same User and session and never creates a second account. Confirming email, resetting a password, and confirming an email change are likewise retry-safe: a second consume of a spent token reads as already done. Sign-in, refresh, and recovery *requests* mint or ask again by design; recovery sends still use cooldown so a repeated ask does not spam mail.
- **Sign-up with Google** creates the user already **email-verified**, because the Google account's address is verified; no verification email is sent. The person accepts the **privacy notice** and account terms before the User is created, exactly as on the email-and-password form.
- A **Google sign-up** prefills the new User's profile from the verified Google account: its **given name**, **family name**, and **profile picture** become the User's first name, last name, and image, and the picture is recorded as **Google-sourced**. The Google **locale** seeds the **language preference** only when the sign-up form did not supply one, and only when it maps to a supported UI language; an unsupported or missing locale leaves the preference unset.
- **Linking a verified Google identity to an existing active User**, and every later Google sign-in for that User, fills only the profile details the User is missing: **given name**, **family name**, **profile picture**, and a supported **language preference** taken from the Google account. A **profile picture** is filled only while the User has never uploaded one and has not removed the Google picture; an uploaded or explicitly removed picture is a user-owned choice that a later Google sign-in never replaces or restores. Other details the User already holds are never replaced, and a complete profile is left unchanged. An unknown Google identity still creates no account, and a soft-deleted account still requires email reactivation without any profile change.
- **Every successful sign-in** — with email and password or with Google — sends a **sign-in confirmation email** to the User's sign-in email once the session is issued. The message confirms that the sign-in happened, carries **no action link**, and never gates, delays, or reverses the sign-in. How the message is delivered belongs to the emails subject.
- A **Google identity** belongs to at most one active User, and a User links at most one Google identity. When the verified Google email matches an existing active User that holds no Google identity, Project Imperium links that Google identity to the same User and marks the sign-in email verified; it never creates a duplicate. If that User already holds a different Google identity, the link is refused, the account is left unchanged, and the person signs in with the existing method.
- A User may hold a password, a Google identity, or both, and always keeps **at least one working sign-in method**. An account created through Google has no password; an account created with a password gains a Google identity when the person first signs in with Google using the same verified email.
- **Google sign-in to a soft-deleted account** does not restore access. The person must complete the normal email-confirmed **reactivation**, exactly as with any other sign-in method.
- **Changing the sign-in email** requires re-authentication with a current sign-in method (password or Google), is **token-verified** by a link sent to the **new address**, is **cooldown-limited**, **notifies the old address**, enforces **uniqueness among active accounts**, and **revokes other sessions**.
- **Password reset** is available to every User. A Google-only User may use it to set a password and then sign in with either method; a password login on an account with no password fails with the same generic invalid-credentials outcome.
- **Password management** on the Sign-in & security page lets a User set or change the password. A password User proves the **current password**; a Google-only User proves a **linked Google identity**; an account holding both may use **either proof**. The new password is entered twice, checked against the shared policy and the confirmation match on the form and again on the server, and every other refresh session is revoked while the session that made the change stays signed in. A successful set updates the session's password-presence state without a reload and sends **no** password-changed email in this slice. When Google sign-in is unavailable and the account has no password, the page points to the **password-reset flow** rather than weakening re-authentication.
- The same verification and change flow applies to **every user** — a business registrant is not a special case.
- The account area's **Sign-in & security** destination is the credential and account-facts surface. It shows the read-only sign-in email with the verified email-change entry, an unverified-email banner with resend, read-only Google connected/not-connected status, the password set/change entry, and read-only account facts: account creation time, email-verified state, privacy notice acceptance time, whether an email change is pending and when it was requested, when the last verification message was requested, and whether a password and/or Google identity exists. It never shows tokens, token expiries, the pending email address, the Google subject, internal session counters, marketing consent state, or reset-request timestamps.

### 3.8 Business contact email and go-live

Each **Business** carries its **own contact email**, verified by the same token flow. It is **never a credential**.

- A business may be **created as an incomplete draft and configured over time**, before verification.
- A business is **not live until its contact email is verified** *and* its **go-live checklist** is complete; an admin/owner then toggles it live (the checklist and toggle belong to the business subject). **Not live** means **absent from customer discovery** and **unable to take customer orders or bookings**.
- Project Imperium shows a clear **warning on the business page** until the contact email is verified.

### 3.9 Account creation paths

A user comes into existence through one of three paths, and Project Imperium **never duplicates a person**:

1. **Self sign-up** — a person signs up and becomes a customer user, with **email and password** or with **Google**.
2. **Managed employee** — a manager or above hires through the employees subject by linking an **existing user by email**. If no user exists for that email, Project Imperium creates the user (a customer) first, then the membership.
3. **Business registration** — a **signed-in user** registers a business; the registrant already exists as a user, and registration creates (or updates) their **Owner**, the **Company** (existing or new), and the **Business**. It does **not** create an Employee membership; the Owner may join the workforce later on a paid plan (employees subject).

Creating a User through self sign-up — including **Google sign-up** — and through managed-employee creation when Project Imperium creates the User requires acknowledging the **privacy notice** and account terms before the account is created. Full privacy rules belong to the privacy, consent, and DSAR subject.

### 3.10 Sessions

Project Imperium issues a short-lived **access token** and a **refresh session**. A User may hold **more than one** refresh session at a time (for example the same person signed in on phone and laptop). An access token is accepted only while the refresh session it was issued for still exists, is not revoked, is not expired, and matches the account generation when that account still exists. A token with no refresh session is refused. Signing out ends that session's access token and leaves the person's other sessions signed in. Project Imperium can revoke a user's refresh sessions wholesale whenever the password is reset or changed, or the sign-in email is verified as changed. Only a refresh session issued after that change stays valid. The **mode** from §3.6 is recorded in a server-side session so guards can enforce it; switching mode updates that record. How staff use concurrent sessions on personal or venue-provided devices with **one User per session**, and that shared login / PIN / quick-switch identity is out of scope, belong to the staff-sessions subject. The **superadmin console's authentication realm is entirely separate** and belongs to the superadmin subject.

### 3.11 Personal profile and preferences

The **User** holds the person's **client personal detail** — name, sign-in email, phone, a structured personal address with an optional multiline **additional details** field, birth date, gender, nationality, image — a **language preference**, and a **theme preference**. The UI language follows the person independently of the business's currency. When language preference is unset, **browser language** seeds it. The theme preference is **Light**, **Dark**, or **System**; when unset, the effective appearance is **System**. Both preferences are edited on the **Preferences** page and follow the person across sessions and devices (ADR-0017); existing accounts are not migrated and keep an unset theme preference until the person chooses one. The **Profile** page edits the personal details and the photo; the sign-in email, email change, and verification status and resend live only on **Sign-in & security**, with no duplicate controls on Profile. The Profile photo may be added, replaced, or removed. Project Imperium records whether the picture is **Google-sourced**, **uploaded**, or **removed**; provenance is what makes the person's choice durable across later Google sign-ins. Removing a stored photo clears the image URL and records the removal: an uploaded asset is deleted from storage, a Google-hosted picture is not (it is not ours to delete), and a later Google sign-in never restores a removed picture. An account that has never had a photo records nothing, so a later Google sign-in may still seed one. The chrome avatar falls back to initials immediately; a failed remote deletion leaves the stored image unchanged and shows a localized error, so no orphaned asset or broken URL is created. The User may also hold **saved payment methods** for in-app customer checkout (how those methods capture money belongs to the payments-and-tax subject). **Employee tax number**, **national ID number**, and other employment identifiers live only on the **Employee** membership (employees subject), not on the User. **Favorites** are a preference of the same User (§3.12). **Marketing consent**, engagement-mute reachability, and **Download my data** are User-level privacy controls owned by the privacy, consent, and DSAR subject (with the engagement mute meaning owned by notifications). **Birth date** is required before the person may turn marketing consent on or check out **Alcoholic drinks** tax-category goods on self-channels; those age floors belong to privacy. The global **account area** destinations that edit these fields are owned by the user-navigation subject; Business has no Me group.

### 3.12 Favorites

- A **favorite** is a signed-in customer's bookmark of exactly one **Business**. Only a **live** (discoverable) venue may be favorited. Draft or offline venues cannot be added.
- Favorites are **account-bound**: there is no anonymous or device-only favorites list. They travel with the User across sessions and devices.
- A user may hold **at most one favorite per business**. Favoriting again does not create a duplicate. There is **no maximum** number of distinct venues.
- **Add and remove are a toggle.** Unfavoriting removes the bookmark from the customer's list; the customer does not see a soft-delete trail for favorites.
- A user may favorite **any live venue**, including venues they **own or work at** — every user is always a customer.
- Customers add or remove favorites from the venue's **public profile** and from **discovery** cards where the control is shown, and browse the full list on the customer app's **Favorites** page. The list is ordered **most recently favorited first**.
- While a favorited venue is **offline**, it is **hidden** from the customer's favorites list and quick access. When it is live again, it **reappears** if the favorite still exists. If the business is **gone** (closed / removed from the platform's active set), the favorite is **dropped**.
- Favoriting **never** sends a notification or email — not to the venue, not to the customer. Venue reviews remain the ratings-and-comments subject's concern.

### 3.13 Inbox and order history

The **notification inbox** and **order history** belong to the **User** and are **shared across customer and business modes** — a person's history does not fork by mode. Both live on the global **account area**, which opens from either mode without changing the stored mode. **Orders** is the account destination for order history; until that surface ships it shows a localized not-built-yet state and reads no orders.

### 3.14 Account deletion

Deleting an account is **self-service** and **two-phase**:

1. **Request → pending deletion.** The account enters a **pending-deletion** state for a **15-day grace window**. Sign-in **still works** during the window, precisely so the user can **cancel** the deletion; the account is otherwise not public.
2. **Soft delete.** After the window, the **soft-delete marker** is applied and **sign-in is blocked**. The data is **retained** (see §3.16).

Deletion is **blocked until the user resolves every business they own** — each must be **transferred to another user** or **closed** first. Deletion **never cascades** into other people's records: Project Imperium does not silently destroy data that others depend on. The user's favorites are retained with the account under the soft-delete convention and are not visible while sign-in is blocked.

### 3.15 Reactivation

A soft-deleted account can be **reactivated**, but reactivation is **never completed inside the app alone** — it always requires **confirming a link sent to the account's sign-in email**, so knowing an email — or presenting the linked Google account — is never enough to reach a deleted account's data. Reactivation **restores the user, the customer identity, their history, and their favorites** (subject to the live/offline rules in §3.12); memberships return **only if still valid** at their venues, and otherwise stay terminated (employees subject).

### 3.16 Soft delete, platform-wide

Under Project Imperium's **soft-delete convention**, an identity — a **User**, **Owner**, **Company**, **Employee**, or **Business** — is soft-deleted by marking it deleted and stamping the time, retained, and reactivatable under the rules above; uniqueness is enforced among active identities, so reusing a soft-deleted email means **reactivating** that account, not creating a duplicate. Operators and routes do not physically remove these identities. **Retention purge** after soft-delete — including inactivity-driven soft-delete of non-owner users — belongs to the plan quotas and data retention subject and always obeys that subject’s **data-integrity rule**.

### 3.17 Inactive users

Long absence without sign-in may lead to soft-delete of a **non-owner** User after notice. A User who **owns any Business** is never auto soft-deleted for inactivity. Full windows, emails, private-only cascade, and later purge rules belong to the plan quotas and data retention subject.

---

## 4. Roles and entitlements

### Base access layers

Identity-facing summary; full layer defaults, assignment, and the capability catalogue live in the access-and-permissions subject.

| Layer | Identity powers |
| --- | --- |
| **Customer** | Holds a **User**; may use the public Customer surface unsigned for browse and basket assembly; signs in for account-bound actions and payment; manages their own profile, **favorites**, and account deletion. Always available to everyone. |
| **Employee** | Everything a customer can do, plus business mode when schedule-eligible (entry window or open session; not Suspended or Terminated). |
| **Supervisor** | Everything an employee can do for mode eligibility — still **schedule-gated** for Business. Elevated Service defaults belong to access-and-permissions; no Manage. |
| **Manager** | Always allowed into business mode when the membership allows. Manage, hiring, schedules, and access assignment belong to their subjects / access-and-permissions. |
| **Admin** | Full venue control, including ownership actions and Manage; always allowed into business mode when the membership allows. Only the owning user creates or demotes admin (access-and-permissions). |

### Per-user capabilities

Owned by the access-and-permissions subject (catalogue, role-bound grants, assignment rules).

### Who can do what

| Activity | Who |
| --- | --- |
| Sign up / sign in with email and password or Google / switch mode | Anyone may sign up or sign in by either method; Business on the mode toggle needs eligible business access |
| Link a Google identity to an existing User | The person who proves the same verified Google email; the account is the same User, never a duplicate |
| Register a business | Any user (becomes the **Owner** with Owner access at that venue; no Employee membership unless they later join the workforce) |
| Edit Company legal name and tax number | The owning user (Owner chrome **Company**) |
| Own / transfer / close a business | The owning user |
| Override a membership's base layer / assign capabilities | Access-and-permissions subject (managers and above within its assignment rules) |
| Hire, edit HR, terminate, rehire | Employees subject (managers and above; rehire admin/owner) |
| Edit schedules / approve time-off | Schedules subject (managers and above) |
| Delete one's own account | The account's user |
| Accept privacy notice and terms at User creation | The person creating the User (privacy, consent, and DSAR subject) |
| Manage marketing consent / Download my data | The signed-in user (privacy, consent, and DSAR subject) |
| Keep account after inactive-user warning | The account's user (sign in or keep-account confirmation; rules in plan quotas and data retention) |
| Reactivate a soft-deleted account | The account's user, by email-confirmed link |
| Favorite or unfavorite a live venue | The signed-in user (customer identity) |
| Browse own favorites list | The signed-in user |
| See another user's favorites | No one |
| Manage Owners, plans, and commission | The superadmin (superadmin subject) |
