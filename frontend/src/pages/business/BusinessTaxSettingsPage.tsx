import { useTranslation } from "react-i18next";
import {
  taxCategoriesEnums,
  type TaxCategory,
} from "restaurant-pos-packages/enums";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  BusinessProfileSettingsFormShell,
  BusinessProfileSettingsLoadingCard,
} from "../../components/BusinessProfileSettingsFormShell";
import type { BusinessProfileSettingsReady } from "@/hooks/useBusinessProfileSettingsController";

/** i18n label key for each tax category, resolved at render time. */
const TAX_CATEGORY_LABEL_KEYS: Record<TaxCategory, string> = {
  Food: "taxSettings.categories.food",
  "Non-alcoholic drinks": "taxSettings.categories.nonAlcoholicDrinks",
  "Alcoholic drinks": "taxSettings.categories.alcoholicDrinks",
  Merchandise: "taxSettings.categories.merchandise",
  Tobacco: "taxSettings.categories.tobacco",
  Tip: "taxSettings.categories.tip",
};

/** Stable, space-free form field id for a tax category. */
function taxCategoryId(category: TaxCategory): string {
  return `bp-tax-${category.toLowerCase().replace(/\s+/g, "-")}`;
}

function TaxSettingsLoadingBody() {
  return (
    <section className="space-y-4">
      <Skeleton className="h-4 w-24" aria-hidden />
      <div className="grid gap-4 sm:grid-cols-2">
        {taxCategoriesEnums.map((category) => (
          <div key={category} className="space-y-2">
            <Skeleton className="h-4 w-40" aria-hidden />
            <Skeleton className="h-10 w-full" aria-hidden />
          </div>
        ))}
      </div>
    </section>
  );
}

/** Business-level tax rates: one percentage per tax category (admin/owner). */
export default function BusinessTaxSettingsPage() {
  return (
    <BusinessProfileSettingsFormShell
      requiredLayer="admin"
      loadingSlot={
        <BusinessProfileSettingsLoadingCard>
          <TaxSettingsLoadingBody />
        </BusinessProfileSettingsLoadingCard>
      }
    >
      {(ctx) => <TaxSections ctx={ctx} />}
    </BusinessProfileSettingsFormShell>
  );
}

function TaxSections({ ctx }: { ctx: BusinessProfileSettingsReady }) {
  const { t } = useTranslation("business");
  const { register } = ctx;

  return (
    <section className="space-y-4">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-foreground">
        {t("taxSettings.sectionTitle")}
      </h2>
      <p className="text-sm text-muted-foreground">
        {t("taxSettings.sectionDescription")}
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        {taxCategoriesEnums.map((category) => (
          <div key={category} className="space-y-2">
            <Label htmlFor={taxCategoryId(category)}>
              {t(TAX_CATEGORY_LABEL_KEYS[category])}
            </Label>
            <div className="relative">
              <Input
                id={taxCategoryId(category)}
                type="number"
                min="0"
                max="100"
                step="0.01"
                className="pr-8"
                {...register(`taxConfig.${category}`, { valueAsNumber: true })}
              />
              <span
                aria-hidden
                className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-muted-foreground"
              >
                {t("taxSettings.percentSuffix")}
              </span>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
