import { describe, expect, it } from "vitest";
import {
  captureCustomerReceiptEmailBodySchema,
  forwardCustomerDocumentBodySchema,
} from "restaurant-pos-packages/schemas/customerDocuments";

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

describe("forwardCustomerDocumentBodySchema", () => {
  it("accepts a document kind and normalizes a valid email", () => {
    expect(
      forwardCustomerDocumentBodySchema.parse({
        kind: "receipt",
        email: "  Guest@Example.COM ",
      }),
    ).toEqual({ kind: "receipt", email: "guest@example.com" });
    expect(
      forwardCustomerDocumentBodySchema.parse({
        kind: "bill",
        email: "guest@example.com",
      }),
    ).toEqual({ kind: "bill", email: "guest@example.com" });
  });

  it("rejects a missing or unknown kind, and an invalid email", () => {
    expect(
      forwardCustomerDocumentBodySchema.safeParse({
        email: "guest@example.com",
      }).success,
    ).toBe(false);
    expect(
      forwardCustomerDocumentBodySchema.safeParse({
        kind: "invoice",
        email: "guest@example.com",
      }).success,
    ).toBe(false);
    expect(
      forwardCustomerDocumentBodySchema.safeParse({
        kind: "receipt",
        email: "nope",
      }).success,
    ).toBe(false);
  });

  it("rejects client-supplied numbering, snapshot, and link fields", () => {
    const base = { kind: "bill", email: "guest@example.com" };
    for (const extra of [
      { number: 1 },
      { billNumber: 1 },
      { receiptNumber: 1 },
      { status: "active" },
      { supersedesNumber: 1 },
      { snapshot: {} },
      { linkedUserId: "507f1f77bcf86cd799439011" },
    ]) {
      expect(
        forwardCustomerDocumentBodySchema.safeParse({ ...base, ...extra })
          .success,
      ).toBe(false);
    }
  });
});
