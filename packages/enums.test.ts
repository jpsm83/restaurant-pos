import { describe, expect, it } from "vitest";
import {
  billingStatusEnums,
  creditCardEnums,
  currencyMinorUnitDigits,
  documentKindEnums,
  fulfilmentStatusEnums,
  goodsTaxCategoriesEnums,
  isUnchargedBillingStatus,
  mainCategoriesEnums,
  orderStatusEnums,
  paymentStatusEnums,
  paymentTakenByCapacityEnums,
  recordablePaymentMethodTypesEnums,
  sellableMainCategoriesEnums,
  taxCategoriesEnums,
  unchargedBillingStatusEnums,
} from "./enums.ts";

describe("sellableMainCategoriesEnums", () => {
  it("is a subset of mainCategoriesEnums", () => {
    expect(
      sellableMainCategoriesEnums.every((category) =>
        mainCategoriesEnums.includes(category),
      ),
    ).toBe(true);
  });
});

describe("goodsTaxCategoriesEnums", () => {
  it("does not include Tip", () => {
    expect(goodsTaxCategoriesEnums).not.toContain("Tip");
  });
});

describe("isUnchargedBillingStatus", () => {
  it("marks only Void and Invitation as uncharged", () => {
    expect(isUnchargedBillingStatus("Void")).toBe(true);
    expect(isUnchargedBillingStatus("Invitation")).toBe(true);
    expect(isUnchargedBillingStatus("Open")).toBe(false);
    expect(isUnchargedBillingStatus("Paid")).toBe(false);
    expect(isUnchargedBillingStatus(undefined)).toBe(false);
  });
});

describe("documentKindEnums", () => {
  it("keeps bill and receipt sequences distinct", () => {
    expect([...documentKindEnums]).toEqual(["bill", "receipt"]);
  });
});

describe("taxCategoriesEnums", () => {
  it("is the five goods categories plus Tip", () => {
    expect([...taxCategoriesEnums]).toEqual([
      "Food",
      "Non-alcoholic drinks",
      "Alcoholic drinks",
      "Merchandise",
      "Tobacco",
      "Tip",
    ]);
    expect([...goodsTaxCategoriesEnums].every((c) => taxCategoriesEnums.includes(c))).toBe(
      true,
    );
  });
});

describe("order lifecycle enums", () => {
  it("keeps order status to Draft and Sent", () => {
    expect([...orderStatusEnums]).toEqual(["Draft", "Sent"]);
  });

  it("keeps fulfilment status to the four forward states", () => {
    expect([...fulfilmentStatusEnums]).toEqual([
      "Sent",
      "Preparing",
      "Ready",
      "Delivered",
    ]);
  });

  it("keeps billing status to Open, Paid, Void, and Invitation", () => {
    expect([...billingStatusEnums]).toEqual([
      "Open",
      "Paid",
      "Void",
      "Invitation",
    ]);
  });

  it("keeps the uncharged statuses to Void and Invitation", () => {
    expect([...unchargedBillingStatusEnums]).toEqual(["Void", "Invitation"]);
    expect(
      unchargedBillingStatusEnums.every((status) =>
        billingStatusEnums.includes(status),
      ),
    ).toBe(true);
  });
});

describe("payment catalogue enums", () => {
  it("records only Cash and Card in stage 1", () => {
    expect([...recordablePaymentMethodTypesEnums]).toEqual(["Cash", "Card"]);
  });

  it("lists the six card network branches", () => {
    expect([...creditCardEnums]).toEqual([
      "Visa",
      "Mastercard",
      "American Express",
      "Discover",
      "Diners Club",
      "Maestro",
    ]);
  });

  it("expresses employee and customer capacities and settled status", () => {
    expect([...paymentTakenByCapacityEnums]).toEqual(["employee", "customer"]);
    expect([...paymentStatusEnums]).toEqual(["settled"]);
  });
});

describe("currencyMinorUnitDigits", () => {
  it("uses zero digits for JPY and two for the other platform currencies", () => {
    expect(currencyMinorUnitDigits("JPY")).toBe(0);
    expect(currencyMinorUnitDigits("USD")).toBe(2);
    expect(currencyMinorUnitDigits("EUR")).toBe(2);
  });
});
