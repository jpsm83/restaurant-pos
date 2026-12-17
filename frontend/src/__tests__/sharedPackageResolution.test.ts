import { describe, expect, it } from "vitest";
import { mainCategoriesEnums } from "restaurant-pos-packages/enums";
import type { IAddress } from "restaurant-pos-packages/interfaces/IAddress";
import { emailSchema } from "restaurant-pos-packages/schemas/primitives";
import { isValidPassword } from "restaurant-pos-packages/utils/passwordPolicy";
import { priceOrdersWithPromotions } from "restaurant-pos-packages/utils/promotionPricing";

const formatAddress = (address: IAddress): string =>
  `${address.city}, ${address.country}`;

/**
 * Workspace-boundary smoke test: the frontend resolves the shared package by
 * name through the root npm workspace, not a hand-maintained path alias.
 */
describe("shared package resolution", () => {
  it("resolves enums, schemas/primitives, interfaces, and utils by package name", () => {
    expect(mainCategoriesEnums).toContain("Food");

    expect(emailSchema.safeParse("owner@restaurant.test").success).toBe(true);
    expect(emailSchema.safeParse("not-an-email").success).toBe(false);
    expect(isValidPassword("Passw0rd!")).toBe(true);
    expect(isValidPassword("weak")).toBe(false);

    // The promotion-pricing module must resolve browser-side: it is pure
    // (no Node/Mongoose imports) so the POS can bundle it for draft estimates.
    const [priced] = priceOrdersWithPromotions({
      promotions: [
        {
          promotionName: "20% Off",
          promotionPeriod: {
            start: new Date(2026, 0, 1),
            end: new Date(2026, 11, 31),
          },
          weekDays: [
            "Sunday",
            "Monday",
            "Tuesday",
            "Wednesday",
            "Thursday",
            "Friday",
            "Saturday",
          ],
          activePromotion: true,
          promotionType: { discountPercent: 20 },
        },
      ],
      ordersArr: [{ orderGrossPrice: 100, businessGoodId: "good-1" }],
      atDateTime: new Date(2026, 0, 5, 12),
    });
    expect(priced.orderNetPrice).toBe(80);
    expect(priced.promotionApplyed).toBe("20% Off");

    expect(
      formatAddress({
        country: "PT",
        state: "Lisboa",
        city: "Lisbon",
        street: "Rua A",
        buildingNumber: "1",
        postCode: "1000-000",
      }),
    ).toBe("Lisbon, PT");
  });
});
