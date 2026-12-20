import type {
  BillingStatus,
  RecordablePaymentMethodType,
  TaxCategory,
} from "../enums.ts";
import type { IAddress } from "./IAddress.ts";

/** Presentation mark of a customer document copy. */
export type CustomerDocumentCopyKind = "original" | "reprint";

/** Shared replacement marker carried by issued customer documents. */
export interface CustomerDocumentReplacement {
  /** Prior active document number this replacement supersedes, when applicable. */
  supersedesNumber?: number;
}

export type CustomerBillAddress = Partial<IAddress>;

export interface CustomerBillLine {
  orderId: string;
  mainGoodName: string;
  addOnNames: string[];
  grossAmount: number;
  netAmount: number;
  billingStatus: BillingStatus;
  /** True for Void/Invitation lines kept on the document as uncharged. */
  uncharged: boolean;
  promotionName?: string;
  manualDiscountPercentage?: number;
}

export interface CustomerBillTaxRow {
  category: TaxCategory;
  ratePercent: number;
  taxableAmount: number;
  taxAmount: number;
}

export interface CustomerBillPayment {
  paymentMethodType: RecordablePaymentMethodType;
  methodBranch: string;
  amount: number;
  tipAmount: number;
}

export interface CustomerBillBatch {
  identificationCode: string;
}

/**
 * The customer-facing pre-settlement check for one staff tab. Live content
 * while the tab is open; carries no review QR, handover pass, or settlement
 * proof fields.
 */
export interface ICustomerBill extends CustomerDocumentReplacement {
  copyKind: CustomerDocumentCopyKind;
  billNumber: number;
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
  lines: CustomerBillLine[];
  taxBreakdown: CustomerBillTaxRow[];
  totalOwed: number;
  totalSettled: number;
  outstandingBalance: number;
  payments: CustomerBillPayment[];
}
