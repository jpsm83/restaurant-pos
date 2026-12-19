/**
 * POS draft pricing — the pure helper behind the tab-workspace builder.
 * Gross is main good plus each add-on occurrence; net comes from the shared
 * promotion algorithm the backend runs at send, so estimates cannot drift.
 */
import { describe, expect, it } from "vitest";

import { priceDraftLine } from "../pos/draftPricing";

const burger = { id: "g-burger", sellingPrice: 12.99 };
const cheese = { id: "g-cheese", sellingPrice: 1.5 };
const bacon = { id: "g-bacon", sellingPrice: 2 };

const lunchPromo = {
  promotionName: "Lunch 20%",
  promotionPeriod: {
    start: "2026-01-01T00:00:00.000Z",
    end: "2026-12-31T23:59:59.000Z",
  },
  weekDays: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
  activePromotion: true,
  promotionType: { discountPercent: 20 },
  businessGoodsToApplyIds: ["g-burger"],
};

describe("priceDraftLine", () => {
  it("sums the main good and every add-on occurrence as gross, with no promotion", () => {
    const priced = priceDraftLine({
      mainGood: burger,
      addOns: [cheese, cheese, bacon],
    });

    expect(priced.orderGrossPrice).toBe(17.99);
    expect(priced.orderNetPrice).toBe(17.99);
    expect(priced.orderCostPrice).toBe(0);
    expect(priced.promotionApplyed).toBeUndefined();
  });

  it("applies the shared promotion algorithm to the gross", () => {
    const priced = priceDraftLine({
      mainGood: burger,
      addOns: [cheese],
      promotions: [lunchPromo],
      // 2026-06-15 is a Monday; resolve the weekday in UTC.
      atDateTime: new Date("2026-06-15T12:00:00.000Z"),
      timeZone: "UTC",
    });

    expect(priced.orderGrossPrice).toBe(14.49);
    expect(priced.orderNetPrice).toBe(11.59);
    expect(priced.promotionApplyed).toBe("Lunch 20%");
  });

  it("ignores promotions targeting other goods", () => {
    const priced = priceDraftLine({
      mainGood: cheese,
      addOns: [],
      promotions: [lunchPromo],
      atDateTime: new Date("2026-06-15T12:00:00.000Z"),
      timeZone: "UTC",
    });

    expect(priced.orderGrossPrice).toBe(1.5);
    expect(priced.orderNetPrice).toBe(1.5);
    expect(priced.promotionApplyed).toBeUndefined();
  });

  it("rounds to the currency minor unit for zero-decimal currencies", () => {
    const priced = priceDraftLine({
      mainGood: { id: "g-sushi", sellingPrice: 101 },
      addOns: [{ id: "g-miso", sellingPrice: 50 }],
      promotions: [
        {
          ...lunchPromo,
          businessGoodsToApplyIds: ["g-sushi"],
          promotionType: { discountPercent: 10 },
        },
      ],
      atDateTime: new Date("2026-06-15T12:00:00.000Z"),
      timeZone: "UTC",
      digits: 0,
    });

    // 10% off ¥151 is ¥135.9, stored as the whole yen ¥136.
    expect(priced.orderGrossPrice).toBe(151);
    expect(priced.orderNetPrice).toBe(136);
  });
});
