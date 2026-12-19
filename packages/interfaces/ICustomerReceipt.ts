import type {
  CustomerBillAddress,
  CustomerBillBatch,
  CustomerBillLine,
  CustomerBillPayment,
  CustomerBillTaxRow,
  CustomerDocumentCopyKind,
} from "./ICustomerBill.ts";

/** A receipt line carries the bill line plus its derived allergens. */
export interface CustomerReceiptLine extends CustomerBillLine {
  /** Derived allergens from the main good and add-ons; [] is explicit none. */
  allergens: string[];
}

/** A receipt payment carries the bill payment plus its persisted tender outcome. */
export interface CustomerReceiptPayment extends CustomerBillPayment {
  tenderedAmount: number;
  changeAmount: number;
  keptAmount: number;
}

/**
 * The separate Review us block: an opaque review-invite token, its absolute
 * invitation URL under the reserved review path, and the server-rendered QR.
 */
export interface CustomerReceiptReviewQr {
  token: string;
  url: string;
  qrDataUrl: string;
}

/**
 * The customer-facing post-settlement proof for one fully settled sales
 * instance. Issued once at full settlement and immutable thereafter.
 */
export interface ICustomerReceipt {
  copyKind: CustomerDocumentCopyKind;
  receiptNumber: number;
  billNumber?: number;
  issuedAt: string;
  workDay: string;
  timezone: string;
  currency: string;
  venue: {
    tradeName: string;
    address?: CustomerBillAddress;
  };
  company: {
    legalName?: string;
    taxNumber?: string;
  };
  salesPoint: {
    name?: string;
    type?: string;
  };
  batches: CustomerBillBatch[];
  lines: CustomerReceiptLine[];
  taxBreakdown: CustomerBillTaxRow[];
  reviewQr: CustomerReceiptReviewQr;
  totalOwed: number;
  totalSettled: number;
  outstandingBalance: number;
  payments: CustomerReceiptPayment[];
}
