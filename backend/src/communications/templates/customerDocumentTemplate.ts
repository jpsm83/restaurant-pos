/**
 * Customer bill / receipt email copy.
 *
 * Renders the frozen document body into complete plain-text and rich parts,
 * including the separate Review us QR block on receipts. Labels follow the
 * recipient language (English fallback); authored names, addresses, and line
 * text are included as data, escaped only in the rich part.
 */
import {
  resolveAccountEmailLanguage,
  type AccountEmailLanguage,
} from "../../auth/recipientLanguage.ts";
import type {
  CustomerBillAddress,
  CustomerBillLine,
  CustomerBillTaxRow,
  ICustomerBill,
} from "restaurant-pos-packages/interfaces/ICustomerBill";
import type {
  CustomerReceiptPayment,
  ICustomerReceipt,
} from "restaurant-pos-packages/interfaces/ICustomerReceipt";

export interface CustomerDocumentEmailContent {
  subject: string;
  text: string;
  html: string;
}

export interface BuildCustomerDocumentEmailContentParams {
  document: ICustomerBill | ICustomerReceipt;
  language?: string | null;
  forwardedCopy?: boolean;
}

type DocumentEmailTranslation = {
  receiptSubject: string;
  billSubject: string;
  venueFallback: string;
  forwardedCopy: string;
  receiptTitle: string;
  billTitle: string;
  billReference: string;
  legalName: string;
  taxNumber: string;
  issuedAt: string;
  workDay: string;
  salesPoint: string;
  salesPointWithType: string;
  batchCodes: string;
  items: string;
  addOns: string;
  allergens: string;
  noAllergens: string;
  promotion: string;
  manualDiscount: string;
  uncharged: string;
  taxBreakdown: string;
  taxableAtRate: string;
  payments: string;
  noPayments: string;
  paymentTendered: string;
  paymentChange: string;
  paymentKept: string;
  paymentTip: string;
  totalOwed: string;
  totalSettled: string;
  outstandingBalance: string;
  reviewUs: string;
  reviewQrAlt: string;
  billingStatus: Record<string, string>;
  paymentMethods: Record<string, string>;
  taxCategories: Record<string, string>;
};

const translations: Record<AccountEmailLanguage, DocumentEmailTranslation> = {
  en: {
    receiptSubject: "Your receipt from {{venue}}",
    billSubject: "Your bill from {{venue}}",
    venueFallback: "the venue",
    forwardedCopy: "Forwarded copy",
    receiptTitle: "Receipt {{number}}",
    billTitle: "Bill {{number}}",
    billReference: "Bill {{number}}",
    legalName: "Legal name",
    taxNumber: "Tax number",
    issuedAt: "Issued",
    workDay: "Work day",
    salesPoint: "Sales point",
    salesPointWithType: "Sales point: {{name}} ({{type}})",
    batchCodes: "Batch codes",
    items: "Items",
    addOns: "Add-ons",
    allergens: "Allergens",
    noAllergens: "No declared allergens",
    promotion: "Promotion",
    manualDiscount: "Manual discount",
    uncharged: "Uncharged",
    taxBreakdown: "Tax breakdown",
    taxableAtRate: "{{amount}} taxable at {{rate}}%",
    payments: "Payments",
    noPayments: "No payments recorded.",
    paymentTendered: "Tendered",
    paymentChange: "Change",
    paymentKept: "Surplus kept",
    paymentTip: "Tip",
    totalOwed: "Total owed",
    totalSettled: "Total settled",
    outstandingBalance: "Outstanding balance",
    reviewUs: "Review us",
    reviewQrAlt: "Review us QR code",
    billingStatus: {
      Open: "Open",
      Paid: "Paid",
      Void: "Void",
      Invitation: "Invitation",
    },
    paymentMethods: { Cash: "Cash", Card: "Card" },
    taxCategories: {
      Food: "Food",
      "Non-alcoholic drinks": "Non-alcoholic drinks",
      "Alcoholic drinks": "Alcoholic drinks",
      Merchandise: "Merchandise",
      Tobacco: "Tobacco",
      Tip: "Tip",
    },
  },
  es: {
    receiptSubject: "Tu recibo de {{venue}}",
    billSubject: "Tu cuenta de {{venue}}",
    venueFallback: "el local",
    forwardedCopy: "Copia reenviada",
    receiptTitle: "Recibo {{number}}",
    billTitle: "Cuenta {{number}}",
    billReference: "Cuenta {{number}}",
    legalName: "Razón social",
    taxNumber: "NIF",
    issuedAt: "Emitida",
    workDay: "Jornada",
    salesPoint: "Punto de venta",
    salesPointWithType: "Punto de venta: {{name}} ({{type}})",
    batchCodes: "Códigos de lote",
    items: "Artículos",
    addOns: "Extras",
    allergens: "Alérgenos",
    noAllergens: "Sin alérgenos declarados",
    promotion: "Promoción",
    manualDiscount: "Descuento manual",
    uncharged: "Sin cargo",
    taxBreakdown: "Desglose de impuestos",
    taxableAtRate: "{{amount}} gravable al {{rate}} %",
    payments: "Pagos",
    noPayments: "No hay pagos registrados.",
    paymentTendered: "Entregado",
    paymentChange: "Cambio",
    paymentKept: "Excedente guardado",
    paymentTip: "Propina",
    totalOwed: "Total adeudado",
    totalSettled: "Total liquidado",
    outstandingBalance: "Saldo pendiente",
    reviewUs: "Valóranos",
    reviewQrAlt: "Código QR para valorarnos",
    billingStatus: {
      Open: "Abierto",
      Paid: "Pagado",
      Void: "Anulado",
      Invitation: "Invitación",
    },
    paymentMethods: { Cash: "Efectivo", Card: "Tarjeta" },
    taxCategories: {
      Food: "Comida",
      "Non-alcoholic drinks": "Bebidas sin alcohol",
      "Alcoholic drinks": "Bebidas con alcohol",
      Merchandise: "Mercancía",
      Tobacco: "Tabaco",
      Tip: "Propina",
    },
  },
};

const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const interpolate = (
  template: string,
  values: Record<string, string>,
): string =>
  template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) =>
    values[key] !== undefined ? values[key] : "",
  );

function formatAddress(address: CustomerBillAddress | undefined): string {
  if (!address) return "";
  const streetLine = [
    address.street,
    address.buildingNumber,
    address.doorNumber,
  ]
    .filter(Boolean)
    .join(" ");
  const locality = [address.city, address.state, address.postCode]
    .filter(Boolean)
    .join(", ");
  return [streetLine, address.complement, locality, address.country]
    .filter(Boolean)
    .join(" · ");
}

function formatMoney(
  value: number,
  currency: string,
  language: AccountEmailLanguage,
): string {
  const locale = language === "es" ? "es-ES" : "en-US";
  if (currency && /^[A-Za-z]{3}$/.test(currency)) {
    try {
      return new Intl.NumberFormat(locale, {
        style: "currency",
        currency: currency.toUpperCase(),
      }).format(value);
    } catch {
      // Fall through to the currency-code form for non-ISO codes.
    }
  }
  return `${value.toFixed(2)}${currency ? ` ${currency}` : ""}`;
}

function formatNumber(value: number, language: AccountEmailLanguage): string {
  try {
    return new Intl.NumberFormat(language === "es" ? "es-ES" : "en-US").format(
      value,
    );
  } catch {
    return String(value);
  }
}

function formatDateTime(
  issuedAt: string,
  timezone: string,
  language: AccountEmailLanguage,
): string {
  const date = new Date(issuedAt);
  if (Number.isNaN(date.getTime())) return issuedAt;
  try {
    return new Intl.DateTimeFormat(language === "es" ? "es-ES" : "en-US", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: timezone || "UTC",
    }).format(date);
  } catch {
    return issuedAt;
  }
}

function isReceipt(
  document: ICustomerBill | ICustomerReceipt,
): document is ICustomerReceipt {
  return "receiptNumber" in document;
}

function lineDetail(
  line: CustomerBillLine,
  t: DocumentEmailTranslation,
  money: (value: number) => string,
  language: AccountEmailLanguage,
  reportAllergens: boolean,
): { main: string; extras: string[] } {
  const extras: string[] = [];
  if (line.addOnNames.length > 0) {
    extras.push(`${t.addOns}: ${line.addOnNames.join(", ")}`);
  }
  if (reportAllergens && "allergens" in line) {
    const allergens = line.allergens as string[];
    extras.push(
      `${t.allergens}: ${
        allergens.length > 0 ? allergens.join(", ") : t.noAllergens
      }`,
    );
  }
  if (line.promotionName) {
    extras.push(`${t.promotion}: ${line.promotionName}`);
  }
  if (line.manualDiscountPercentage !== undefined) {
    extras.push(
      `${t.manualDiscount}: ${formatNumber(
        line.manualDiscountPercentage,
        language,
      )}%`,
    );
  }
  const status =
    line.billingStatus && line.billingStatus !== "Open"
      ? ` · ${t.billingStatus[line.billingStatus] ?? line.billingStatus}`
      : "";
  const uncharged = line.uncharged ? ` · ${t.uncharged}` : "";
  const gross =
    line.grossAmount !== line.netAmount
      ? ` (${money(line.grossAmount)})`
      : "";
  return {
    main: `${line.mainGoodName} — ${money(line.netAmount)}${gross}${status}${uncharged}`,
    extras,
  };
}

export function buildCustomerDocumentEmailContent(
  params: BuildCustomerDocumentEmailContentParams,
): CustomerDocumentEmailContent {
  const language = resolveAccountEmailLanguage(params.language);
  const t = translations[language];
  const document = params.document;
  const receipt = isReceipt(document);
  const money = (value: number) =>
    formatMoney(value, document.currency, language);
  const venueName = document.venue.tradeName.trim() || t.venueFallback;

  const subjectTemplate = receipt ? t.receiptSubject : t.billSubject;
  const baseSubject = interpolate(subjectTemplate, { venue: venueName });
  const subject = params.forwardedCopy
    ? `${t.forwardedCopy}: ${baseSubject}`
    : baseSubject;

  const text: string[] = [];
  const html: string[] = [];
  const addParagraph = (plain: string, rich?: string) => {
    text.push(plain);
    html.push(`<p>${rich ?? escapeHtml(plain)}</p>`);
  };
  const addHeading = (plain: string) => {
    text.push(plain);
    html.push(`<h3>${escapeHtml(plain)}</h3>`);
  };

  if (params.forwardedCopy) {
    addParagraph(t.forwardedCopy);
  }

  const title = interpolate(
    receipt ? t.receiptTitle : t.billTitle,
    { number: String(receipt ? document.receiptNumber : document.billNumber) },
  );
  addHeading(title);
  if (receipt && document.billNumber != null) {
    addParagraph(
      interpolate(t.billReference, {
        number: String(document.billNumber),
      }),
    );
  }

  // Venue and document identity.
  addParagraph(document.venue.tradeName);
  const address = formatAddress(document.venue.address);
  if (address) addParagraph(address);
  if (document.company.legalName) {
    addParagraph(`${t.legalName}: ${document.company.legalName}`);
  }
  if (document.company.taxNumber) {
    addParagraph(`${t.taxNumber}: ${document.company.taxNumber}`);
  }
  addParagraph(
    `${t.issuedAt}: ${formatDateTime(
      document.issuedAt,
      document.timezone,
      language,
    )}`,
  );
  addParagraph(`${t.workDay}: ${document.workDay}`);
  if (document.salesPoint.name) {
    addParagraph(
      document.salesPoint.type
        ? interpolate(t.salesPointWithType, {
            name: document.salesPoint.name,
            type: document.salesPoint.type,
          })
        : `${t.salesPoint}: ${document.salesPoint.name}`,
    );
  }
  if (document.batches.length > 0) {
    addParagraph(
      `${t.batchCodes}: ${document.batches
        .map((batch) => batch.identificationCode)
        .join(", ")}`,
    );
  }

  // Lines.
  addHeading(t.items);
  html.push("<ul>");
  for (const line of document.lines) {
    const detail = lineDetail(line, t, money, language, receipt);
    text.push(`- ${detail.main}`);
    html.push(`<li>${escapeHtml(detail.main)}`);
    if (detail.extras.length > 0) {
      for (const extra of detail.extras) {
        text.push(`  ${extra}`);
      }
      html.push(
        `<div>${detail.extras.map((extra) => escapeHtml(extra)).join("<br>")}</div>`,
      );
    }
    html.push("</li>");
  }
  html.push("</ul>");

  // Tax breakdown.
  const taxRows: CustomerBillTaxRow[] = document.taxBreakdown;
  if (taxRows.length > 0) {
    addHeading(t.taxBreakdown);
    html.push("<ul>");
    for (const row of taxRows) {
      const category = t.taxCategories[row.category] ?? row.category;
      const plain = `${category}: ${money(row.taxAmount)} — ${interpolate(
        t.taxableAtRate,
        {
          amount: money(row.taxableAmount),
          rate: formatNumber(row.ratePercent, language),
        },
      )}`;
      text.push(`- ${plain}`);
      html.push(`<li>${escapeHtml(plain)}</li>`);
    }
    html.push("</ul>");
  }

  // Payments.
  addHeading(t.payments);
  if (document.payments.length === 0) {
    addParagraph(t.noPayments);
  } else {
    html.push("<ul>");
    for (const rawPayment of document.payments) {
      const payment = rawPayment as CustomerBillPaymentWithTender;
      const method = t.paymentMethods[payment.paymentMethodType] ??
        payment.paymentMethodType;
      const branch =
        payment.paymentMethodType !== "Cash" && payment.methodBranch
          ? ` · ${payment.methodBranch}`
          : "";
      const parts = [`${method}${branch}: ${money(payment.amount)}`];
      if (payment.tipAmount > 0) {
        parts.push(`${t.paymentTip}: ${money(payment.tipAmount)}`);
      }
      if (
        receipt &&
        "tenderedAmount" in payment &&
        payment.tenderedAmount !== undefined
      ) {
        parts.push(
          `${t.paymentTendered}: ${money(payment.tenderedAmount)}`,
        );
        if ((payment.changeAmount ?? 0) > 0) {
          parts.push(`${t.paymentChange}: ${money(payment.changeAmount ?? 0)}`);
        }
        if ((payment.keptAmount ?? 0) > 0) {
          parts.push(`${t.paymentKept}: ${money(payment.keptAmount ?? 0)}`);
        }
      }
      const main = parts[0];
      const extras = parts.slice(1);
      text.push(`- ${main}`);
      for (const extra of extras) text.push(`  ${extra}`);
      html.push(`<li>${escapeHtml(main)}`);
      if (extras.length > 0) {
        html.push(
          `<div>${extras.map((extra) => escapeHtml(extra)).join("<br>")}</div>`,
        );
      }
      html.push("</li>");
    }
    html.push("</ul>");
  }

  // Totals.
  addParagraph(`${t.totalOwed}: ${money(document.totalOwed)}`);
  addParagraph(`${t.totalSettled}: ${money(document.totalSettled)}`);
  addParagraph(
    `${t.outstandingBalance}: ${money(document.outstandingBalance)}`,
  );

  // Separate Review us block on meal receipts.
  if (receipt) {
    addHeading(t.reviewUs);
    const url = document.reviewQr.url;
    text.push(url);
    html.push(
      `<div><img src="${escapeHtml(document.reviewQr.qrDataUrl)}" alt="${escapeHtml(
        t.reviewQrAlt,
      )}" style="width:240px;height:240px;" /><p><a href="${escapeHtml(
        url,
      )}">${escapeHtml(url)}</a></p></div>`,
    );
  }

  const htmlBody = `
    <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto; padding: 20px; color: #111827;">
      ${html.join("\n")}
    </div>
  `;

  return {
    subject,
    text: text.join("\n"),
    html: htmlBody,
  };
}

type CustomerBillPaymentWithTender =
  | CustomerReceiptPayment
  | ICustomerBill["payments"][number];
