export const mainCategoriesEnums = [
  "Food",
  "Set Menu",
  "Beverage",
  "Merchandise",
  "Cleaning",
  "Office",
  "Furniture",
  "Disposable",
  "Services",
  "Equipment",
  "Other",
] as string[];

/** Sellable menu categories a business good and subcategory node may use. */
export const sellableMainCategoriesEnums = [
  "Food",
  "Beverage",
  "Set Menu",
  "Merchandise",
  "Other",
] as const;

export type SellableMainCategory =
  (typeof sellableMainCategoriesEnums)[number];

/** Goods tax categories a business good may use. Tip rates tips only. */
export const goodsTaxCategoriesEnums = [
  "Food",
  "Non-alcoholic drinks",
  "Alcoholic drinks",
  "Merchandise",
  "Tobacco",
] as const;

export type GoodsTaxCategory = (typeof goodsTaxCategoriesEnums)[number];

/**
 * Tax categories a business rates, one rate each. Distinct from the goods enum:
 * `Tip` rates tips only and never maps to a business good. Always the goods
 * categories plus `Tip`, so the two enums cannot drift.
 */
export const taxCategoriesEnums = [
  ...goodsTaxCategoriesEnums,
  "Tip",
] as const;

export type TaxCategory = (typeof taxCategoriesEnums)[number];

/** Day-of sellability of a business good. Independent of on-menu. */
export const availabilityStateEnums = [
  "Available",
  "Sold out",
  "Manually unavailable",
] as const;

export type AvailabilityState = (typeof availabilityStateEnums)[number];

/** Fractional digits a tax-inclusive price may carry in a given currency. */
export function currencyMinorUnitDigits(currency: string): number {
  return currency === "JPY" ? 0 : 2;
}

/** Platform-seeded top-level subcategory labels under each sellable category. */
export const DEFAULT_SUBCATEGORY_SEEDS: Record<
  SellableMainCategory,
  readonly string[]
> = {
  Food: ["Starter", "Main", "Side", "Dessert", "Other"],
  Beverage: ["Soft drink", "Hot drink", "Beer", "Wine", "Spirit", "Other"],
  "Set Menu": ["Set menu", "Other"],
  Merchandise: ["Merchandise", "Other"],
  Other: ["Other"],
};

export const paymentMethodsEnums = ["Cash", "Card", "Crypto", "Other"] as string[];

/** Payment-method types recordable at settlement in stage 1 (Cash and Card only). */
export const recordablePaymentMethodTypesEnums = ["Cash", "Card"] as const;

export type RecordablePaymentMethodType =
  (typeof recordablePaymentMethodTypesEnums)[number];

/** Who took a payment: a staff membership or the customer on a self-service channel. */
export const paymentTakenByCapacityEnums = ["employee", "customer"] as const;

export type PaymentTakenByCapacity =
  (typeof paymentTakenByCapacityEnums)[number];

/** Stage 1 payments are recorded as settled immediately; no pending state. */
export const paymentStatusEnums = ["settled"] as const;

export type PaymentStatus = (typeof paymentStatusEnums)[number];

/**
 * What happens to a tender surplus over amount + tip: returned as change,
 * recorded as tip (digital payments only), or kept by the employee
 * off-record (cash only — never a recorded tip line).
 */
export const paymentSurplusDispositionEnums = ["change", "tip", "keep"] as const;

export type PaymentSurplusDisposition =
  (typeof paymentSurplusDispositionEnums)[number];

export const currenctyEnums = ["USD", "EUR", "CHF", "AUD", "CAD", "GBP", "JPY"] as string[];

/** Discovery filter: one or more cuisines per business (`Business.cuisineType` as string[]). */
export const cuisineTypeEnums = [
  "Italian",
  "Japanese",
  "Mexican",
  "American",
  "French",
  "Spanish",
  "Greek",
  "Thai",
  "Chinese",
  "Indian",
  "Korean",
  "Vietnamese",
  "Mediterranean",
  "Middle Eastern",
  "Brazilian",
  "Portuguese",
  "German",
  "British",
  "Fusion",
  "Caribbean",
  "African",
  "Turkish",
  "Lebanese",
  "Other",
] as string[];

export const creditCardEnums = [
  "Visa",
  "Mastercard",
  "American Express",
  "Discover",
  "Diners Club",
  "Maestro",
] as const;

export const cryptoEnums = [
  "Bitcoin",
  "Ethereum",
  "Litecoin",
  "Ripple",
  "Cardano",
  "Polkadot",
  "Dogecoin",
] as string[];

export const otherPaymentEnums = [
  "Voucher",
  "Paypal",
  "Venmo",
  "Apple Pay",
  "Google Pay",
  "Samsung Pay",
] as string[];

export const allPaymentMethodsEnums = [
  ...creditCardEnums,
  ...cryptoEnums,
  ...otherPaymentEnums,
  "Cash",
] as string[];

export const purchaseUnitEnums = [
  "Unit",
  "Dozen",
  "Case",
  "Slice",
  "Portion",
  "Piece",
  "Packet",
  "Bag",
  "Block",
  "Box",
  "Can",
  "Jar",
  "Bunch",
  "Bundle",
  "Roll",
  "Bottle",
  "Container",
  "Crate",
  "Gallon",
] as string[];

export const printerStatusEnums = ["Online", "Offline", "Out of paper", "Error"] as string[];

export const locationEnums = ["Table", "Room", "Seat", "Bar", "Counter", "Spot", "Other"] as string[];

/** Valid salesPointType values; includes "delivery" for virtual delivery sales points. */
export const salesPointTypeEnums = [
  "table",
  "room",
  "bar",
  "seat",
  "counter",
  "spot",
  "delivery",
  "other",
] as string[];

export const notificationEnums = ["Warning", "Emergency", "Info", "Message", "Promotion", "Birthday", "Event"] as string[];

export const salesInstanceStatusEnums = ["Occupied", "Reserved", "Bill", "Closed"] as string[];

/**
 * Lifecycle of a staff-tab handover request. `pending` is the only state that
 * blocks a new request; a decided request never blocks a later one.
 */
export const tabHandoverRequestStatusEnums = [
  "pending",
  "accepted",
  "declined",
  "cancelled",
] as const;

export type TabHandoverRequestStatus =
  (typeof tabHandoverRequestStatusEnums)[number];

/** Decision outcome surfaced on a Tab handover decided notification. */
export const tabHandoverOutcomeEnums = [
  "accepted",
  "declined",
  "cancelled",
] as const;

export type TabHandoverOutcome = (typeof tabHandoverOutcomeEnums)[number];

export const reservationStatusEnums = [
  "Pending",
  "Confirmed",
  "Arrived",
  "Seated",
  "Cancelled",
  "NoShow",
  "Completed",
] as string[];

export const subscriptionEnums = ["Free", "Basic", "Premium", "Enterprise"] as string[];

export const genderEnums = ["Man", "Woman", "Other"] as string[];

/** UI languages a User may store as a language preference. */
export const languagePreferenceEnums = ["en", "es"] as string[];

/** Appearance modes a User may store as a theme preference. */
export const themePreferenceEnums = ["light", "dark", "system"] as string[];

const profileImageSources = ["google", "upload", "removed"] as const;

/**
 * Where a User's profile photo came from. `removed` records an explicit
 * removal so a provider picture is never re-imported over the person's choice.
 */
export const profileImageSourceEnums: string[] = [...profileImageSources];

/** The literal union of stored profile photo sources. */
export type ProfileImageSource = (typeof profileImageSources)[number];

/** Active workspace mode stored on a refresh session. */
export const authModeEnums = ["customer", "business"] as string[];

export const userRolesEnums = [
  "Owner",
  "General Manager",
  "Manager",
  "Assistant Manager",
  "MoD",
  "Admin",
  "Operator",
  "Employee",
  "Cashier",
  "Floor Staff",
  "Bartender",
  "Barista",
  "Waiter",
  "Head Chef",
  "Sous Chef",
  "Line Cooks",
  "Kitchen Porter",
  "Cleaner",
  "Security",
  "Host",
  "Runner",
  "Supervisor",
  "Entertainer",
  "Other",
] as string[];

export const managementRolesEnums = [
  "Owner",
  "General Manager",
  "Manager",
  "Assistant Manager",
  "MoD",
  "Admin",
  "Supervisor",
] as string[];

export const orderStatusEnums = ["Draft", "Sent"] as const;
// "Draft" is freely editable and moves no stock; "Sent" is committed in a batch.

/** An order's lifecycle state. */
export type OrderStatus = (typeof orderStatusEnums)[number];

export const billingStatusEnums = [
  "Open",
  "Paid",
  "Void",
  "Invitation",
] as const;

/** An order's payment state. A cancelled order is erased, not given a status. */
export type BillingStatus = (typeof billingStatusEnums)[number];
// OPEN - order is open and can be paid
// PAID - order is paid and can't be changed
// VOID - order been done but is voided by manager, good been lost and business will not be paid, ex: client left without paying, good was badly done and have to be remake, mistake was made
// INVITATION - order is an invitation, no payment is required, ex: business is offering a free meal to a client

/** Billing statuses that stay on the bill uncharged — and so untaxed. */
export const unchargedBillingStatusEnums = ["Void", "Invitation"] as const;

/** An uncharged billing status: listed on the bill, never owed or taxed. */
export type UnchargedBillingStatus =
  (typeof unchargedBillingStatusEnums)[number];

/** True when a line's billing status leaves it on the bill uncharged. */
export function isUnchargedBillingStatus(status: string | undefined): boolean {
  return (
    status !== undefined &&
    (unchargedBillingStatusEnums as readonly string[]).includes(status)
  );
}

/** Document-number sequence kinds: one lifelong sequence per Business each. */
export const documentKindEnums = ["bill", "receipt"] as const;

/** A document number sequence kind. */
export type DocumentKind = (typeof documentKindEnums)[number];

/**
 * Forward-only preparation state of a batch's fulfilment slice. The status
 * lives on the slice (not the order) and advances `Sent → Preparing → Ready →
 * Delivered`; the first slice is always created at `Sent`.
 */
export const fulfilmentStatusEnums = [
  "Sent",
  "Preparing",
  "Ready",
  "Delivered",
] as const;

/** A fulfilment slice's preparation state. */
export type FulfilmentStatus = (typeof fulfilmentStatusEnums)[number];

// metric abreveations for the convert-units library
export const measurementUnitEnums = [
  "unit", // This is not on convert-units library - this is just to recognize the unit as a single item
  "mg", // Milligram
  "g", // Gram
  "kg", // Kilogram
  "oz", // Ounce
  "lb", // Pound
  "ml", // Milliliter
  "l", // Liter
  "kl", // Kiloliter
  "tsp", // Teaspoon
  "Tbs", // Tablespoon
  "fl-oz", // Fluid Ounce
  "cup", // Cup
  "pnt", // Pint
  "qt", // Quart
  "gal", // Gallon
] as string[];

export const allergensEnums = [
  "Gluten",
  "Crustaceans",
  "Eggs",
  "Fish",
  "Peanuts",
  "Soybeans",
  "Milk",
  "Nuts",
  "Celery",
  "Mustard",
  "Sesame",
  "Sulphur dioxide",
  "Lupin",
  "Molluscs",
] as string[];

export const budgetImpactEnums = ["Very Low", "Low", "Medium", "High", "Very High"] as string[];

export const inventoryScheduleEnums = ["daily", "weekly", "monthly"] as string[];

// not in use
// employee can be free to create those subcategories as they wish
export const foodSubCategoryEnums = [
  "Add-ons", // for example, extra cheese, extra bacon, etc.
  "Appetizer",
  "Bake",
  "Bread",
  "Burgers",
  "Condiments",
  "Dairy",
  "Dessert",
  "Entrée",
  "Fish",
  "Fruits",
  "Gluten-Free",
  "Gluten-free",
  "Grains",
  "Herbs & Spices",
  "Main",
  "Meat",
  "Oils & Vinegars",
  "Others",
  "Pasta",
  "Pastries",
  "Pizza",
  "Prepared Meals",
  "Salad",
  "Sandwiches",
  "Sauces",
  "Seafood",
  "Set menu",
  "Snack",
  "Snacks",
  "Starter",
  "Vegetables",
  "Other",
] as string[];

export const beverageSubCategoryEnums = [
  "Beer",
  "Brandy",
  "Champagne",
  "Cocktail",
  "Coffee",
  "Cognac",
  "Energy Drinks",
  "Gin",
  "Juices",
  "Liqueur",
  "Milk",
  "Non-Alcoholic Beer",
  "Non-Alcoholic Wine",
  "Others",
  "Red Wine",
  "Rose Wine",
  "Rum",
  "Soft Drinks",
  "Sparkling Wine",
  "Tea",
  "Tequila",
  "Vodka",
  "Water",
  "Whiskey",
  "White Wine",
] as string[];

export const merchandiseSubCategoryEnums = [
  "Clothing",
  "Accessories",
  "Toys & Games",
  "Health & Beauty",
  "Souvenirs",
  "Others",
] as string[];

export const othersSubcategoryEnums = ["Cleaning", "Office", "Furniture", "Disposable", "Services", "Equipment", "Other"] as string[];

export const weekDaysEnums = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as string[];

export const employeePayFrequencyEnums = ["Hourly", "Daily", "Weekly", "Monthly"] as string[];

/** Employment statuses that keep a membership employed (`active` is true). */
export const activeEmploymentStatusEnums = [
  "Active",
  "Seasonal",
  "Medical absence",
  "Parental leave",
  "Unpaid leave",
] as const;

export type ActiveEmploymentStatus =
  (typeof activeEmploymentStatusEnums)[number];

/** Employment statuses that block access through the membership. */
export const blockedEmploymentStatusEnums = ["Suspended", "Terminated"] as const;

export type BlockedEmploymentStatus =
  (typeof blockedEmploymentStatusEnums)[number];

/** Closed employment-status list for Employee memberships. */
export const employmentStatusEnums = [
  ...activeEmploymentStatusEnums,
  ...blockedEmploymentStatusEnums,
] as const;

export type EmploymentStatus = (typeof employmentStatusEnums)[number];

/** The canonical status that ends employment at a venue. */
export const TERMINATED_EMPLOYMENT_STATUS = "Terminated" as const;

/** True when a stored status keeps the membership employed. */
export function isActiveEmploymentStatus(
  status: string,
): status is ActiveEmploymentStatus {
  return (activeEmploymentStatusEnums as readonly string[]).includes(status);
}

/** True when a stored status blocks access through the membership. */
export function isBlockedEmploymentStatus(
  status: string,
): status is BlockedEmploymentStatus {
  return (blockedEmploymentStatusEnums as readonly string[]).includes(status);
}
