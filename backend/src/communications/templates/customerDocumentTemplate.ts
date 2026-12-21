/**
 * Customer bill / receipt email copy.
 *
 * Renders the frozen document body into complete plain-text and rich parts,
 * including the separate Review us QR block on receipts. Labels follow the
 * recipient language (English fallback); authored names, addresses, and line
 * text are included as data, escaped only in the rich part.
 */
import {
  pickAccountEmailTranslation,
  resolveAccountEmailLanguage,
  type AccountEmailLanguage,
} from "../../auth/recipientLanguage.ts";
import { escapeHtml } from "../../utils/htmlEscape.ts";
import type {
  CustomerBillLine,
  CustomerBillPayment,
  ICustomerBill,
} from "restaurant-pos-packages/interfaces/ICustomerBill";
import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";
import { formatCustomerBillAddress } from "restaurant-pos-packages/utils/customerDocumentAddress";

export interface CustomerDocumentEmailContent {
  subject: string;
  text: string;
  html: string;
}

export interface BuildCustomerDocumentEmailContentParams {
  document: ICustomerBill | ICustomerReceipt;
  language?: string | null;
  forwarded?: boolean;
}

type DocumentEmailTranslation = {
  receiptSubject: string;
  billSubject: string;
  venueFallback: string;
  receiptTitle: string;
  billTitle: string;
  forwardedCopy: string;
  supersedes: string;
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
  salesPointTypes: Record<string, string>;
};

const translations: Record<AccountEmailLanguage, DocumentEmailTranslation> = {
  en: {
    receiptSubject: "Your receipt from {{venue}}",
    billSubject: "Your bill from {{venue}}",
    venueFallback: "the venue",
    receiptTitle: "Receipt {{number}}",
    billTitle: "Bill {{number}}",
    forwardedCopy: "Forwarded copy",
    supersedes: "Supersedes {{number}}",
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
    salesPointTypes: {
      table: "Table",
      room: "Room",
      bar: "Bar",
      seat: "Seat",
      counter: "Counter",
      spot: "Spot",
      delivery: "Delivery",
      other: "Other",
    },
  },
  es: {
    receiptSubject: "Tu recibo de {{venue}}",
    billSubject: "Tu cuenta de {{venue}}",
    venueFallback: "el local",
    receiptTitle: "Recibo {{number}}",
    billTitle: "Cuenta {{number}}",
    forwardedCopy: "Copia reenviada",
    supersedes: "Sustituye a {{number}}",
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
    salesPointTypes: {
      table: "Mesa",
      room: "Sala",
      bar: "Barra",
      seat: "Asiento",
      counter: "Mostrador",
      spot: "Punto",
      delivery: "Entrega",
      other: "Otro",
    },
  },
};

const interpolate = (
  template: string,
  values: Record<string, string>,
): string =>
  template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) =>
    values[key] !== undefined ? values[key] : "",
  );

function formatMoney(
  value: number,
  currency: string,
  locale: string,
): string {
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
  return `${formatNumber(value, locale)}${currency ? ` ${currency}` : ""}`;
}

function formatNumber(value: number, locale: string): string {
  try {
    return new Intl.NumberFormat(locale).format(value);
  } catch {
    return String(value);
  }
}

function formatDateTime(
  issuedAt: string,
  timezone: string,
  locale: string,
): string {
  const date = new Date(issuedAt);
  if (Number.isNaN(date.getTime())) return issuedAt;
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: timezone || "UTC",
    }).format(date);
  } catch {
    return issuedAt;
  }
}

function formatWorkDay(workDay: string, locale: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(workDay);
  if (!match) return workDay;
  const date = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
  );
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeZone: "UTC",
    }).format(date);
  } catch {
    return workDay;
  }
}

type EmailDocumentLine = CustomerBillLine & { allergens: string[] | null };

interface EmailPaymentTender {
  tenderedAmount: number;
  changeAmount: number;
  keptAmount: number;
}

type EmailDocumentPayment = CustomerBillPayment & {
  tender: EmailPaymentTender | null;
};

interface NormalizedEmailDocument {
  kind: "bill" | "receipt";
  number: number;
  billNumber?: number;
  lines: EmailDocumentLine[];
  payments: EmailDocumentPayment[];
  reviewQr: ICustomerReceipt["reviewQr"] | null;
}

/**
 * Normalize the bill/receipt union once so downstream rendering uses one
 * shape instead of re-checking the document, line, and payment variants.
 */
function normalizeDocument(
  document: ICustomerBill | ICustomerReceipt,
): NormalizedEmailDocument {
  if ("receiptNumber" in document) {
    return {
      kind: "receipt",
      number: document.receiptNumber,
      billNumber: document.billNumber,
      lines: document.lines,
      payments: document.payments.map(
        ({ tenderedAmount, changeAmount, keptAmount, ...payment }) => ({
          ...payment,
          tender: { tenderedAmount, changeAmount, keptAmount },
        }),
      ),
      reviewQr: document.reviewQr,
    };
  }
  return {
    kind: "bill",
    number: document.billNumber,
    billNumber: undefined,
    lines: document.lines.map((line) => ({ ...line, allergens: null })),
    payments: document.payments.map((payment) => ({ ...payment, tender: null })),
    reviewQr: null,
  };
}

function lineDetail(
  line: EmailDocumentLine,
  t: DocumentEmailTranslation,
  money: (value: number) => string,
  locale: string,
): { main: string; extras: string[] } {
  const extras: string[] = [];
  if (line.addOnNames.length > 0) {
    extras.push(`${t.addOns}: ${line.addOnNames.join(", ")}`);
  }
  if (line.allergens !== null) {
    extras.push(
      `${t.allergens}: ${
        line.allergens.length > 0 ? line.allergens.join(", ") : t.noAllergens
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
        locale,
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
  const t = pickAccountEmailTranslation(translations, language);
  const locale = language === "es" ? "es-ES" : "en-US";
  const document = params.document;
  const money = (value: number) =>
    formatMoney(value, document.currency, locale);
  const venueName = document.venue.tradeName.trim() || t.venueFallback;
  const normalized = normalizeDocument(document);
  const isReceipt = normalized.kind === "receipt";
  const documentNumber = normalized.number;

  const baseSubject = interpolate(
    isReceipt ? t.receiptSubject : t.billSubject,
    { venue: venueName },
  );
  const subject = params.forwarded
    ? `${t.forwardedCopy} — ${baseSubject}`
    : baseSubject;

  const text: string[] = [];
  const html: string[] = [];
  const addParagraph = (plain: string) => {
    text.push(plain);
    html.push(`<p>${escapeHtml(plain)}</p>`);
  };
  const addHeading = (plain: string) => {
    text.push(plain);
    html.push(`<h3>${escapeHtml(plain)}</h3>`);
  };

  const title = interpolate(isReceipt ? t.receiptTitle : t.billTitle, {
    number: String(documentNumber),
  });
  addHeading(title);
  if (params.forwarded) addParagraph(t.forwardedCopy);
  if (document.supersedesNumber != null) {
    addParagraph(
      interpolate(t.supersedes, {
        number: String(document.supersedesNumber),
      }),
    );
  }
  if (isReceipt && normalized.billNumber != null) {
    addParagraph(
      interpolate(t.billReference, {
        number: String(normalized.billNumber),
      }),
    );
  }

  // Venue and document identity.
  addParagraph(document.venue.tradeName);
  const address = formatCustomerBillAddress(document.venue.address);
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
      locale,
    )}`,
  );
  addParagraph(`${t.workDay}: ${formatWorkDay(document.workDay, locale)}`);
  if (document.salesPoint.name) {
    const salesPointType = document.salesPoint.type
      ? (t.salesPointTypes[document.salesPoint.type] ??
        document.salesPoint.type)
      : undefined;
    addParagraph(
      salesPointType
        ? interpolate(t.salesPointWithType, {
            name: document.salesPoint.name,
            type: salesPointType,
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
  for (const line of normalized.lines) {
    const detail = lineDetail(line, t, money, locale);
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
  if (document.taxBreakdown.length > 0) {
    addHeading(t.taxBreakdown);
    html.push("<ul>");
    for (const row of document.taxBreakdown) {
      const category = t.taxCategories[row.category] ?? row.category;
      const plain = `${category}: ${money(row.taxAmount)} — ${interpolate(
        t.taxableAtRate,
        {
          amount: money(row.taxableAmount),
          rate: formatNumber(row.ratePercent, locale),
        },
      )}`;
      text.push(`- ${plain}`);
      html.push(`<li>${escapeHtml(plain)}</li>`);
    }
    html.push("</ul>");
  }

  // Payments.
  addHeading(t.payments);
  if (normalized.payments.length === 0) {
    addParagraph(t.noPayments);
  } else {
    html.push("<ul>");
    for (const payment of normalized.payments) {
      const method = t.paymentMethods[payment.paymentMethodType] ??
        payment.paymentMethodType;
      // Cash's branch is always "Cash"; the method label already names it.
      const branch =
        payment.paymentMethodType !== "Cash" && payment.methodBranch
          ? ` · ${payment.methodBranch}`
          : "";
      const parts = [`${method}${branch}: ${money(payment.amount)}`];
      if (payment.tipAmount > 0) {
        parts.push(`${t.paymentTip}: ${money(payment.tipAmount)}`);
      }
      if (payment.tender) {
        parts.push(
          `${t.paymentTendered}: ${money(payment.tender.tenderedAmount)}`,
        );
        if (payment.tender.changeAmount > 0) {
          parts.push(
            `${t.paymentChange}: ${money(payment.tender.changeAmount)}`,
          );
        }
        if (payment.tender.keptAmount > 0) {
          parts.push(`${t.paymentKept}: ${money(payment.tender.keptAmount)}`);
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

  // Separate Review us block on meal receipts only; bills carry no review QR.
  if (normalized.reviewQr) {
    addHeading(t.reviewUs);
    const url = normalized.reviewQr.url;
    text.push(url);
    html.push(
      `<div><img src="${escapeHtml(normalized.reviewQr.qrDataUrl)}" alt="${escapeHtml(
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
