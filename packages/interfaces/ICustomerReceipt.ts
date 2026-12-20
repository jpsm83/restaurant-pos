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
 * One receipt's opaque review-invite token and its absolute invitation URL
 * under the reserved review path.
 */
export interface CustomerReceiptReviewInvite {
  token: string;
  url: string;
}

/**
 * The separate Review us block: the receipt's review invite plus its
 * server-rendered QR.
 */
export interface CustomerReceiptReviewQr extends CustomerReceiptReviewInvite {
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
  /** Prior active receipt number this replacement supersedes, when applicable. */
  supersedesNumber?: number;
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
