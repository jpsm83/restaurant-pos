import type { TaxCategory } from "restaurant-pos-packages/enums";

/** i18n label key for each tax category, resolved at render time. */
export const TAX_CATEGORY_LABEL_KEYS: Record<TaxCategory, string> = {
  Food: "taxSettings.categories.food",
  "Non-alcoholic drinks": "taxSettings.categories.nonAlcoholicDrinks",
  "Alcoholic drinks": "taxSettings.categories.alcoholicDrinks",
  Merchandise: "taxSettings.categories.merchandise",
  Tobacco: "taxSettings.categories.tobacco",
  Tip: "taxSettings.categories.tip",
};
