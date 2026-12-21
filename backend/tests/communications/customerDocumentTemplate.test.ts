import { describe, expect, it } from "vitest";
import type { ICustomerBill } from "restaurant-pos-packages/interfaces/ICustomerBill";
import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";
import { buildCustomerDocumentEmailContent } from "../../src/communications/templates/customerDocumentTemplate.ts";

const receipt: ICustomerReceipt = {
  copyKind: "original",
  receiptNumber: 7,
  billNumber: 3,
  issuedAt: "2026-04-12T18:30:00.000Z",
  workDay: "2026-04-12",
  timezone: "America/New_York",
  currency: "USD",
  venue: {
    tradeName: "Café <Test>",
    address: { street: "1 <Main>", city: "Madrid", country: "ES" },
  },
  company: { legalName: "Test & Co", taxNumber: "TAX<1>" },
  salesPoint: { name: "Bar <1>", type: "bar" },
  batches: [{ identificationCode: "B<1>" }],
  lines: [
    {
      orderId: "order-1",
      mainGoodName: "Burger & <script>",
      addOnNames: ["Fries & Co"],
      grossAmount: 12,
      netAmount: 10,
      billingStatus: "Paid",
      uncharged: false,
      promotionName: "Promo <2>",
      manualDiscountPercentage: 5,
      allergens: ["Gluten", "Milk"],
    },
  ],
  taxBreakdown: [
    { category: "Food", ratePercent: 10, taxableAmount: 10, taxAmount: 1 },
  ],
  reviewQr: {
    token: "token-1",
    url: "https://app.example.com/review/token-1?a=1&b=2",
    qrDataUrl: "data:image/png;base64,abc",
  },
  totalOwed: 10,
  totalSettled: 12,
  outstandingBalance: 0,
  payments: [
    {
      paymentMethodType: "Cash",
      methodBranch: "Cash",
      amount: 10,
      tipAmount: 2,
      tenderedAmount: 20,
      changeAmount: 8,
      keptAmount: 0,
    },
  ],
};

describe("customer receipt email content", () => {
  it("renders the full plain and rich receipt with escaped authored data", () => {
    const content = buildCustomerDocumentEmailContent({ document: receipt });

    expect(content.subject).toBe("Your receipt from Café <Test>");
    expect(content.text).toContain("Receipt 7");
    expect(content.text).toContain("Bill 3");
    expect(content.text).toContain("Work day: Apr 12, 2026");
    expect(content.text).toContain("Sales point: Bar <1> (Bar)");
    expect(content.text).toContain("Burger & <script>");
    expect(content.text).toContain("Fries & Co");
    expect(content.text).toContain("Allergens: Gluten, Milk");
    expect(content.text).toContain("Tendered: $20.00");
    expect(content.text).toContain("Change: $8.00");
    expect(content.text).toContain("Review us");
    expect(content.text).toContain(receipt.reviewQr.url);

    expect(content.html).toContain("Café &lt;Test&gt;");
    expect(content.html).toContain("1 &lt;Main&gt;");
    expect(content.html).toContain("Test &amp; Co");
    expect(content.html).toContain("TAX&lt;1&gt;");
    expect(content.html).toContain("Burger &amp; &lt;script&gt;");
    expect(content.html).toContain("Fries &amp; Co");
    expect(content.html).toContain("Promo &lt;2&gt;");
    expect(content.html).toContain(
      'href="https://app.example.com/review/token-1?a=1&amp;b=2"',
    );
    expect(content.html).toContain(receipt.reviewQr.qrDataUrl);
    expect(content.html).not.toContain("<script>");
  });

  it("renders Spanish labels and the explicit no-payments state", () => {
    const content = buildCustomerDocumentEmailContent({
      document: { ...receipt, payments: [] },
      language: "es",
    });

    expect(content.subject).toBe("Tu recibo de Café <Test>");
    expect(content.text).toContain("Recibo 7");
    expect(content.text).toContain("Jornada: 12 abr 2026");
    expect(content.text).toContain("Punto de venta: Bar <1> (Barra)");
    expect(content.text).toContain("Alérgenos: Gluten, Milk");
    expect(content.text).toContain("No hay pagos registrados.");
    expect(content.text).toContain("Valóranos");
    expect(content.html).toContain("<h3>Valóranos</h3>");
  });

  it("falls back to English for an unsupported language", () => {
    const content = buildCustomerDocumentEmailContent({
      document: receipt,
      language: "fr",
    });

    expect(content.subject).toBe("Your receipt from Café <Test>");
    expect(content.text).toContain("Review us");
  });

  it("states the superseded number on replacement documents in English and Spanish", () => {
    const english = buildCustomerDocumentEmailContent({
      document: { ...receipt, supersedesNumber: 6 },
    });
    expect(english.text).toContain("Receipt 7");
    expect(english.text).toContain("Supersedes 6");
    expect(english.html).toContain("<p>Supersedes 6</p>");

    const spanish = buildCustomerDocumentEmailContent({
      document: { ...receipt, supersedesNumber: 6 },
      language: "es",
    });
    expect(spanish.text).toContain("Sustituye a 6");
    expect(spanish.html).toContain("<p>Sustituye a 6</p>");
  });

  it("marks a forwarded receipt copy without changing its number or content", () => {
    const content = buildCustomerDocumentEmailContent({
      document: receipt,
      forwarded: true,
    });

    expect(content.subject).toBe("Forwarded copy — Your receipt from Café <Test>");
    expect(content.text).toContain("Receipt 7");
    expect(content.text).toContain("Forwarded copy");
    expect(content.html).toContain("<p>Forwarded copy</p>");
    expect(content.text).toContain("Review us");
  });

  it("renders a bill without receipt-only allergens or a review block", () => {
    const bill: ICustomerBill = {
      copyKind: "reprint",
      billNumber: 3,
      issuedAt: "2026-04-12T18:30:00.000Z",
      workDay: "2026-04-12",
      timezone: "America/New_York",
      currency: "USD",
      venue: receipt.venue,
      company: receipt.company,
      salesPoint: receipt.salesPoint,
      batches: receipt.batches,
      lines: receipt.lines.map(({ allergens: _allergens, ...line }) => line),
      taxBreakdown: receipt.taxBreakdown,
      totalOwed: 10,
      totalSettled: 10,
      outstandingBalance: 0,
      payments: [receipt.payments[0]],
    };

    const content = buildCustomerDocumentEmailContent({
      document: bill,
      forwarded: true,
    });

    expect(content.subject).toBe("Forwarded copy — Your bill from Café <Test>");
    expect(content.text).toContain("Bill 3");
    expect(content.text).toContain("Forwarded copy");
    expect(content.text).toContain("Burger & <script>");
    expect(content.text).not.toContain("Review us");
    expect(content.text).not.toContain("Allergens:");
    expect(content.html).not.toContain("Review us");
  });
});
