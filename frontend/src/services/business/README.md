# Business services (`frontend/src/services/business`)

This folder contains the **frontend business domain layer** for venue profile loading/updating and related helpers. The design splits **HTTP + React Query**, **DTO → form mapping**, **form → multipart payload**, and **Zod validation** into small modules, with a single **barrel** (`businessService.ts`) as the public entry point for the rest of the app.

---

## Module map

| File | Role |
|------|------|
| `businessService.ts` | **Public barrel**: shared TypeScript types, re-exports API functions and hooks, mapper, and payload builder. |
| `businessProfileApi.ts` | **Transport + TanStack Query**: Axios calls, `BusinessServiceError`, multipart config, profile-update dedupe, diagnostics, React Query hooks. |
| `businessProfileMapper.ts` | **Server → UI**: `businessDtoToFormValues` and normalizers for opening hours / delivery windows / enums. |
| `businessProfilePayload.ts` | **UI → server**: `formValuesToUpdatePayload` builds `FormData` for `PATCH`. |
| `businessProfileFormSchema.ts` | **Validation**: `buildBusinessProfileSchema()` (Zod) aligned with the form shape; composed with i18n messages in **`useBusinessProfileSettingsController`** via **`zodResolver`**. |
| `*.test.ts` | Vitest coverage for API behavior, schema rules, and coalescing. |

---

## Public API and how the app imports it

Application code should import from the barrel path that matches your alias setup. Current usages include:

- `@/services/business/businessService` — **recommended** (explicit file; resolves to this folder’s barrel).

The barrel exports:

- **Types**: `BusinessProfileFormValues`, `BusinessProfileDto`, `BusinessOpeningHourFormValue`, `DeliveryOpeningWindowFormValue`, `ManagementContactOption`, success/response types, etc.
- **Functions**: `getBusinessById`, `updateBusinessProfile`, `fetchManagementContactOptions`, `businessDtoToFormValues`, `formValuesToUpdatePayload`.
- **Hooks**: `useBusinessProfileQuery`, `useUpdateBusinessProfileMutation`.
- **Errors**: `BusinessServiceError`.

`businessProfileFormSchema.ts` is **not** re-exported from the barrel; the settings shell controller imports it to build the **`zodResolver`** (other callers, e.g. tests, import the module directly).

---

## End-to-end data flow

```mermaid
flowchart LR
  subgraph API
    GET["GET /api/v1/business/:id"]
    PATCH["PATCH /api/v1/business/:id"]
  end
  subgraph Mapper
    D2F["businessDtoToFormValues"]
  end
  subgraph UI
    RHF["React Hook Form\nBusinessProfileFormValues"]
  end
  subgraph Payload
    F2P["formValuesToUpdatePayload"]
  end
  GET --> D2F --> RHF
  RHF --> F2P --> PATCH
```

1. **Load profile**: `useBusinessProfileQuery` → `getBusinessById` → JSON `BusinessProfileDto`.
2. **Hydrate form**: `businessDtoToFormValues(dto)` produces `BusinessProfileFormValues` (defaults, trimmed strings, normalized arrays).
3. **User edits**: form state stays in `BusinessProfileFormValues` shape.
4. **Save**: `formValuesToUpdatePayload(values)` → `FormData` → `updateBusinessProfile(businessId, formData)`.

---

## `businessService.ts` (type hub + barrel)

This file is intentionally **mostly types and re-exports**:

- Aligns the form model with **`IBusinessProfileDto`** / **`IBusinessProfileAddress`** from `restaurant-pos-packages/interfaces/IBusiness` via aliases (`BusinessProfileDto`, etc.).
- Defines **`BusinessProfileFormValues`**, the canonical client-side shape for venue profile forms (address, cuisine/categories, delivery flags, metrics, opening hours, delivery windows, reporting).
- Re-exports implementation from `businessProfileApi`, `businessProfileMapper`, and `businessProfilePayload`.

**Dependency note:** `businessProfileApi.ts` imports **types only** from `./businessService` to avoid runtime circular imports; the barrel then re-exports the API module. TypeScript erases those imports at compile time, so the cycle is safe.

---

## `businessProfileApi.ts` (HTTP, errors, React Query)

### Shared HTTP client

Uses `../http` (Axios instance with app defaults, e.g. credentials). All paths are under `/api/v1/...`.

### Multipart (`FormData`) and `Content-Type`

The shared Axios instance may default to `application/json`. For `FormData`, the browser must set **`multipart/form-data` with a boundary**. The module defines `multipartFormDataConfig` with a `transformRequest` that **removes** the `Content-Type` header so Axios lets the runtime set the correct multipart header. This applies to `updateBusinessProfile` — `PATCH /api/v1/business/:businessId`.

### `BusinessServiceError`

Extends `ServiceRequestError` from `../serviceErrors.ts`. Failures are normalized with `toServiceRequestError`, using **status-specific** user-facing fallbacks for fetch/update (401, 403, 404, 409 on update, etc.).

### Session handling

The signed-in User's access token comes from the shared `../http` client. A venue profile save carries no new session payload.

### Profile fetch diagnostics

`getBusinessById` logs structured console messages (`scope: "services.businessProfile"`) for success and failure (duration, status, message). Useful when debugging slow or failing loads.

### Profile save: idempotency and in-flight coalescing

- **`Idempotency-Key`**: minted by the shared `runKeyedAttempt` helper as one UUID per intentional profile save. A retry of the same `FormData` reuses the key; a corrected payload or a later save gets a new key. The backend rail replays the stored response and skips the handler, so a retry does not send a second profile-change notice. **`X-Correlation-Id`** mirrors the accepted key for diagnostics.
- **`inFlightProfileUpdates`**: a `Map<requestSignature, Promise<...>>` keyed by `businessId` plus the canonical `FormData` signature. Repeating the same in-flight save returns the **same promise** (coalesced); a different payload for the same business starts its own request. Diagnostics log `stage: "coalesced"`. The map entry is cleared in `finally` when that promise settles.

### Plain JSON GET (management contacts)

`fetchManagementContactOptions(businessId, signal?)` calls  
`GET /api/v1/employees/business/:businessId/management-contacts` and returns an array (empty array if the response is not an array). Used by controllers/pages that need select options for “contact person” or similar.

### React Query

- **`useBusinessProfileQuery(businessId, enabled?)`**: `queryKey` from `../queryKeys` — `queryKeys.business.detail(businessId)` or `detailPending()` when id is missing; `queryFn` delegates to `getBusinessById` with `signal`.
- **`useUpdateBusinessProfileMutation`**: mutation variables `{ businessId, formData }` → `updateBusinessProfile`.

---

## `businessProfileMapper.ts` (DTO → form)

### `businessDtoToFormValues(dto)`

Maps `BusinessProfileDto` → `BusinessProfileFormValues`:

- **Strings**: trimmed; missing fields become `""`.
- **Server-owned fields**: the business contact `email` and credentials are **not** part of the form model, so the profile PATCH carries neither.
- **Image**: `imageFile: null`; `imageUrl` from DTO.
- **Cuisine**: `normalizeCuisineTypes` supports legacy **string** or **string[]** from API; values are matched case-insensitively against `cuisineTypeEnums` from `restaurant-pos-packages/enums`; unknown values dropped.
- **Categories**: `normalizeCategories` maps to `foodSubCategoryEnums`; deduped.
- **Metrics**: nested `supplierGoodWastePercentage` and top-level percentages use **`DEFAULT_BUSINESS_METRICS`** when numbers are missing or non-finite.
- **Opening hours / delivery windows**: `normalizeBusinessOpeningHours` and `normalizeDeliveryOpeningWindows` validate `dayOfWeek` (0–6), require `HH:MM` strings, and drop invalid rows.

These normalizers are **exported** so `businessProfilePayload` can reuse them when serializing form state back to JSON strings inside `FormData`.

---

## `businessProfilePayload.ts` (form → `FormData`)

### `formValuesToUpdatePayload(values)`

Builds the **multipart PATCH** body expected by the backend:

- **Scalar fields**: `tradeName`, `phoneNumber`, `currencyTrade`, `contactPerson`, `acceptsDelivery` (boolean as string). Blank text and enum fields are omitted so a draft save leaves them unchanged.
- **Nested JSON as strings**: `address`, `metrics`, `cuisineType`, `categories`, `businessOpeningHours`, `deliveryOpeningWindows`, `reportingConfig` (only if `weeklyReportStartDay` is a finite number).
- **Partial address**: only non-empty address keys are sent, so a draft can be completed across visits; an entirely blank address is omitted.
- **No credentials or contact email**: this payload never carries `email` / `confirmEmail` / `password` / `currentPassword` — the backend rejects them as unknown keys on the profile PATCH.
- **Delivery**: `deliveryRadius` / `minOrder` only if finite numbers (nullable skipped when null).
- **Enums on write**: `filterToAllowedEnums` restricts `cuisineType` and `categories` to known enum values before `JSON.stringify`.
- **Image**: if `imageFile` is set and `size > 0`, appends file as `imageUrl` (field name matches backend convention for uploads).

**Important:** This function does not perform Zod validation; **`useBusinessProfileSettingsController`** validates with **`zodResolver(buildBusinessProfileSchema(…))`** before calling the mutation.

---

## `businessProfileFormSchema.ts` (Zod)

### `buildBusinessProfileSchema(messages)`

Returns a Zod object schema whose shape mirrors **`BusinessProfileFormValues`**. Every validation message (enum, time, day, non-negative, weekly start day, image, opening range, and delivery range) is caller-supplied, so the schema has no English defaults and the active locale owns the copy:

- Profile fields are optional so a draft can be saved with any subset; blank text and enum values are treated as omitted, while any present value is validated.
- Subscription and currency enums from `restaurant-pos-packages/enums`.
- The business contact `email` and credentials are **not** part of the form shape or this schema.
- Opening hours and delivery windows: `HH:MM` regex, `closeTime` after `openTime`, day 0–6.
- Metrics and non-negative numbers for delivery radius / min order (nullable).

Exported types: `BusinessProfileSchema`, `BusinessProfileSchemaValues`.

**Usage:** `useBusinessProfileSettingsController` builds the schema with **`business.profileForm.validation.*`** and passes it to **`zodResolver`**. **`BusinessProfileSettingsFormShell`** shows a short summary **`Alert`** when submit validation fails. Vitest coverage lives in `businessProfileFormSchema.test.ts`.

**Gate-only settings:** `useBusinessProfileSettingsGate` (exported from **`useBusinessProfileSettingsController.ts`**) powers **`BusinessProfileSettingsStaticShell`** with a single profile query and no RHF/mutation.

---

## Cross-cutting dependencies

| Dependency | Usage |
|------------|--------|
| `restaurant-pos-packages/interfaces/IBusiness` | DTO/metrics shapes. |
| `restaurant-pos-packages/enums` | Cuisine, food categories, currency (schema + mapper + payload). |
| `../http` | Axios instance. |
| `../queryKeys` | Stable React Query keys for business detail. |
| `../serviceErrors.ts` | `ServiceRequestError`, `toServiceRequestError`. |

---

## Loading UI (split business settings)

**`BusinessProfileSettingsFormShell`** / **`BusinessProfileSettingsStaticShell`** pass a **`loadingSlot`** while the profile query is pending. These pages use the shared **`BusinessProfileSettingsLoadingCard`** and compose **`Skeleton`** so the placeholder **matches the loaded DOM**, avoiding layout shift:

- **`BusinessProfileSettingsPage`**: one **`section`** with header, logo column + trade name, the read-only business contact email, then the grid (phone, currency, cuisine, categories, contact, timezone).
- **`BusinessAddressSettingsPage`**: **`section`** + **`header`**, address grid with full-width rows for street and complement, map column with title + map-sized skeleton.

The general skeleton policy lives in **`docs/conventions/building.md`**; the pages above are reference implementations for profile and address.

## Typical consumers in this codebase

- **`useBusinessProfileSettingsController`**: imports hooks and helpers from `@/services/business/businessService` (query, mutations, mapper, payload, management contacts). Colocated in the same module: **`useBusinessProfileSettingsGate`** (profile fetch gate only) so the query is not duplicated and static settings pages avoid mounting RHF.
- **`BusinessAddressSettingsPage`**: `businessDtoToFormValues` for local form initialization patterns.
- **`BusinessDeliverySettingsPage`**: type-only import of `BusinessProfileFormValues`.

When adding a new field end-to-end:

1. Extend **`IBusiness`** / backend contract if needed.
2. Extend **`BusinessProfileFormValues`** in `businessService.ts`.
3. Update **`businessDtoToFormValues`** and **`formValuesToUpdatePayload`**.
4. Update **`buildBusinessProfileSchema`** and its tests.
5. Adjust UI and controller; keep **`queryKeys`** and cache invalidation in sync if the query shape changes.

---

## Testing

- **`businessService.test.ts`**: Mocks `../http`; asserts PATCH URLs, idempotency headers, retry key reuse, and **concurrent update coalescing**.
- **`businessProfileFormSchema.test.ts`**: Validates representative schema success/failure cases.

Run from the frontend package (e.g. `pnpm vitest run src/services/business` or project-wide test script).

---

## Summary

The **barrel** (`businessService.ts`) defines the **single form/DTO vocabulary** and exports **network + cache** primitives from **`businessProfileApi.ts`**. **`businessProfileMapper.ts`** makes server data safe and consistent for the UI; **`businessProfilePayload.ts`** reverses the mapping into the backend’s **multipart + JSON-in-fields** contract. **`businessProfileFormSchema.ts`** provides optional, strict client validation aligned with that same shape. Together they keep profile settings and future venue flows consistent without a single oversized module.
