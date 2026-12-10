import { describe, expect, it } from "vitest";
import {
  currencyMinorUnitDigits,
  goodsTaxCategoriesEnums,
  mainCategoriesEnums,
  sellableMainCategoriesEnums,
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

describe("currencyMinorUnitDigits", () => {
  it("uses zero digits for JPY and two for the other platform currencies", () => {
    expect(currencyMinorUnitDigits("JPY")).toBe(0);
    expect(currencyMinorUnitDigits("USD")).toBe(2);
    expect(currencyMinorUnitDigits("EUR")).toBe(2);
  });
});
