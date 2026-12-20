import { describe, expect, it } from "vitest";
import { captureCustomerReceiptEmailBodySchema } from "restaurant-pos-packages/schemas/customerDocuments";

describe("captureCustomerReceiptEmailBodySchema", () => {
  it("accepts and normalizes a valid optional email", () => {
    const parsed = captureCustomerReceiptEmailBodySchema.parse({
      email: "  Guest@Example.COM ",
    });
    expect(parsed).toEqual({ email: "guest@example.com" });
  });

  it("accepts null to clear the optional email", () => {
    expect(
      captureCustomerReceiptEmailBodySchema.parse({ email: null }),
    ).toEqual({ email: null });
  });

  it("rejects an invalid or missing email", () => {
    expect(
      captureCustomerReceiptEmailBodySchema.safeParse({ email: "nope" })
        .success,
    ).toBe(false);
    expect(
      captureCustomerReceiptEmailBodySchema.safeParse({ email: "" }).success,
    ).toBe(false);
    expect(captureCustomerReceiptEmailBodySchema.safeParse({}).success).toBe(
      false,
    );
  });

  it("rejects client-supplied identity, match, numbering, and snapshot fields", () => {
    const base = { email: "guest@example.com" };
    for (const extra of [
      { linkedUserId: "507f1f77bcf86cd799439011" },
      { accountMatch: true },
      { billNumber: 1 },
      { receiptNumber: 1 },
      { snapshot: {} },
    ]) {
      expect(
        captureCustomerReceiptEmailBodySchema.safeParse({ ...base, ...extra })
          .success,
      ).toBe(false);
    }
  });
});
