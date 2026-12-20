import { describe, expect, it } from "vitest";
import { formatCustomerBillAddress } from "./customerDocumentAddress.ts";

describe("formatCustomerBillAddress", () => {
  it("returns an empty string when the address is missing", () => {
    expect(formatCustomerBillAddress(undefined)).toBe("");
  });

  it("formats street, locality, and country in order", () => {
    expect(
      formatCustomerBillAddress({
        street: "Main St",
        buildingNumber: "123",
        doorNumber: "2B",
        complement: "Floor 3",
        city: "Los Angeles",
        state: "CA",
        postCode: "90001",
        country: "USA",
      }),
    ).toBe("Main St 123 2B · Floor 3 · Los Angeles, CA, 90001 · USA");
  });

  it("omits missing address parts without leaving stray separators", () => {
    expect(
      formatCustomerBillAddress({
        street: "Rua A",
        buildingNumber: "1",
        city: "Lisbon",
        country: "PT",
      }),
    ).toBe("Rua A 1 · Lisbon · PT");
  });
});
