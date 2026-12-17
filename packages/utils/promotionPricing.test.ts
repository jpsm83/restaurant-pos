import { describe, expect, it } from "vitest";
import {
  priceOrdersWithPromotions,
  type PromotionPricingPromotion,
} from "./promotionPricing.ts";

// Monday 5 January 2026, local noon — getDay() is Monday in any timezone.
const at = new Date(2026, 0, 5, 12, 0, 0);
const allWeekDays = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const promotion = (
  overrides: Partial<PromotionPricingPromotion> = {},
): PromotionPricingPromotion => ({
  promotionName: "Promo",
  promotionPeriod: {
    start: new Date(2026, 0, 4, 0, 0, 0),
    end: new Date(2026, 0, 6, 23, 59, 59),
  },
  weekDays: allWeekDays,
  activePromotion: true,
  promotionType: { discountPercent: 20 },
  businessGoodsToApplyIds: [],
  applyToDelivery: false,
  ...overrides,
});

const order = (overrides: Record<string, unknown> = {}) => ({
  orderGrossPrice: 100,
  orderCostPrice: 12,
  businessGoodId: "good-1",
  addOns: ["add-on-1"],
  ...overrides,
});

const price = (
  promotions: PromotionPricingPromotion[],
  orders: ReturnType<typeof order>[],
  flow?: "delivery" | "seated",
) => priceOrdersWithPromotions({ promotions, ordersArr: orders, atDateTime: at, flow });

describe("priceOrdersWithPromotions", () => {
  it("applies a percentage discount", () => {
    const [priced] = price([promotion()], [order()]);
    expect(priced.orderGrossPrice).toBe(100);
    expect(priced.orderNetPrice).toBe(80);
    expect(priced.promotionApplyed).toBe("Promo");
    expect(priced.discountPercentage).toBe(20);
  });

  it("passes cost and add-ons through untouched", () => {
    const [priced] = price([promotion()], [order()]);
    expect(priced.orderCostPrice).toBe(12);
    expect(priced.addOns).toEqual(["add-on-1"]);
  });

  it("applies a fixed price, deriving the discount percentage", () => {
    const [priced] = price(
      [promotion({ promotionType: { fixedPrice: 50 } })],
      [order()],
    );
    expect(priced.orderNetPrice).toBe(50);
    expect(priced.discountPercentage).toBe(50);
    expect(priced.promotionApplyed).toBe("Promo");
  });

  it("gives fixed price precedence over a percentage when both are set", () => {
    const [priced] = price(
      [promotion({ promotionType: { fixedPrice: 40, discountPercent: 10 } })],
      [order()],
    );
    expect(priced.orderNetPrice).toBe(40);
  });

  it("applies full complimentary at 100%", () => {
    const [priced] = price(
      [promotion({ promotionType: { fullComplimentary: true } })],
      [order()],
    );
    expect(priced.orderNetPrice).toBe(0);
    expect(priced.discountPercentage).toBe(100);
  });

  it("approximates two-for-one as 50% off a single order", () => {
    const [priced] = price(
      [promotion({ promotionType: { twoForOne: true } })],
      [order()],
    );
    expect(priced.orderNetPrice).toBe(50);
    expect(priced.discountPercentage).toBe(50);
  });

  it("approximates three-for-two as 33.33% off a single order", () => {
    const [priced] = price(
      [promotion({ promotionType: { threeForTwo: true } })],
      [order()],
    );
    expect(priced.orderNetPrice).toBeCloseTo(66.67);
    expect(priced.discountPercentage).toBe(33.33);
  });

  it("approximates second-half-price as 25% off a single order", () => {
    const [priced] = price(
      [promotion({ promotionType: { secondHalfPrice: true } })],
      [order()],
    );
    expect(priced.orderNetPrice).toBe(75);
    expect(priced.discountPercentage).toBe(25);
  });

  it("never lets a percentage discount take the net price below zero", () => {
    const [priced] = price(
      [promotion({ promotionType: { discountPercent: 150 } })],
      [order()],
    );
    expect(priced.orderNetPrice).toBe(0);
  });

  it("selects the lowest net price when several promotions apply", () => {
    const [priced] = price(
      [
        promotion({ promotionName: "Ten", promotionType: { discountPercent: 10 } }),
        promotion({ promotionName: "Thirty", promotionType: { discountPercent: 30 } }),
      ],
      [order()],
    );
    expect(priced.orderNetPrice).toBe(70);
    expect(priced.promotionApplyed).toBe("Thirty");
  });

  it("keeps the first promotion when net prices tie", () => {
    const [priced] = price(
      [
        promotion({ promotionName: "First", promotionType: { discountPercent: 30 } }),
        promotion({ promotionName: "Second", promotionType: { discountPercent: 30 } }),
      ],
      [order()],
    );
    expect(priced.promotionApplyed).toBe("First");
  });

  it("leaves the price unchanged when no promotion has an effective type", () => {
    const [priced] = price([promotion({ promotionType: {} })], [order()]);
    expect(priced.orderNetPrice).toBe(100);
    expect(priced.promotionApplyed).toBeUndefined();
    expect(priced.discountPercentage).toBeUndefined();
  });

  it("does not apply inactive promotions", () => {
    const [priced] = price([promotion({ activePromotion: false })], [order()]);
    expect(priced.orderNetPrice).toBe(100);
    expect(priced.promotionApplyed).toBeUndefined();
  });

  it("applies a promotion at the exact window boundaries", () => {
    const [priced] = price(
      [promotion({ promotionPeriod: { start: at, end: at } })],
      [order()],
    );
    expect(priced.orderNetPrice).toBe(80);
  });

  it("gives percentage precedence over full-complimentary when both are set", () => {
    const [priced] = price(
      [
        promotion({
          promotionType: { discountPercent: 10, fullComplimentary: true },
        }),
      ],
      [order()],
    );
    expect(priced.orderNetPrice).toBe(90);
    expect(priced.discountPercentage).toBe(10);
  });

  it("does not apply promotions outside the active window", () => {
    const [priced] = price(
      [
        promotion({
          promotionPeriod: {
            start: new Date(2026, 0, 6, 0, 0, 0),
            end: new Date(2026, 0, 7, 0, 0, 0),
          },
        }),
      ],
      [order()],
    );
    expect(priced.orderNetPrice).toBe(100);
    expect(priced.promotionApplyed).toBeUndefined();
  });

  it("does not apply promotions on a non-matching weekday", () => {
    const [priced] = price([promotion({ weekDays: ["Tuesday"] })], [order()]);
    expect(priced.orderNetPrice).toBe(100);
    expect(priced.promotionApplyed).toBeUndefined();
  });

  it("applies to any good when the target list is empty", () => {
    const [priced] = price([promotion()], [order({ businessGoodId: "other" })]);
    expect(priced.orderNetPrice).toBe(80);
  });

  it("applies only to targeted goods when the target list is set", () => {
    const targeted = promotion({ businessGoodsToApplyIds: ["good-2"] });
    const [missed] = price([targeted], [order()]);
    expect(missed.orderNetPrice).toBe(100);
    expect(missed.promotionApplyed).toBeUndefined();

    const [matched] = price([targeted], [order({ businessGoodId: "good-2" })]);
    expect(matched.orderNetPrice).toBe(80);
  });

  it("matches ids by string value, so ObjectId-like ids compare equal", () => {
    const objectIdLike = { toString: () => "good-1" };
    const targeted = promotion({
      businessGoodsToApplyIds: [objectIdLike],
    });
    const [priced] = price([targeted], [order()]);
    expect(priced.orderNetPrice).toBe(80);
  });

  it("uses only delivery promotions in the delivery flow", () => {
    const seated = promotion({
      promotionName: "Seated",
      promotionType: { discountPercent: 50 },
      applyToDelivery: false,
    });
    const delivery = promotion({
      promotionName: "Delivery",
      promotionType: { discountPercent: 10 },
      applyToDelivery: true,
    });
    const [priced] = price([seated, delivery], [order()], "delivery");
    expect(priced.orderNetPrice).toBe(90);
    expect(priced.promotionApplyed).toBe("Delivery");
  });

  it("uses only non-delivery promotions outside the delivery flow", () => {
    const seated = promotion({
      promotionName: "Seated",
      promotionType: { discountPercent: 50 },
      applyToDelivery: false,
    });
    const delivery = promotion({
      promotionName: "Delivery",
      promotionType: { discountPercent: 10 },
      applyToDelivery: true,
    });
    const [priced] = price([seated, delivery], [order()]);
    expect(priced.orderNetPrice).toBe(50);
    expect(priced.promotionApplyed).toBe("Seated");
  });

  it("returns an order unchanged when it has no gross price or no good", () => {
    const [free] = price([promotion()], [order({ orderGrossPrice: 0 })]);
    expect(free.orderNetPrice).toBe(0);
    expect(free.promotionApplyed).toBeUndefined();

    const [noGood] = price([promotion()], [order({ businessGoodId: undefined })]);
    expect(noGood.orderNetPrice).toBe(100);
    expect(noGood.promotionApplyed).toBeUndefined();
    expect(noGood.addOns).toEqual(["add-on-1"]);
  });

  it("drops empty add-ons from the priced output", () => {
    const [priced] = price([promotion()], [order({ addOns: [] })]);
    expect(priced.addOns).toBeUndefined();
  });

  it("prices each order independently", () => {
    const targeted = promotion({ businessGoodsToApplyIds: ["good-1"] });
    const priced = price(
      [targeted],
      [order(), order({ businessGoodId: "good-9", orderGrossPrice: 40 })],
    );
    expect(priced[0].orderNetPrice).toBe(80);
    expect(priced[1].orderNetPrice).toBe(40);
    expect(priced[1].promotionApplyed).toBeUndefined();
  });
});
