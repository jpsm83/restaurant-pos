import type { RecordablePaymentMethodType } from "../enums.ts";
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

/** A receipt payment carries the recorded payment plus its tender outcome. */
export interface CustomerReceiptPayment extends CustomerBillPayment {
  paymentMethodType: RecordablePaymentMethodType;
  methodBranch: string;
  amount: number;
  tipAmount: number;
  tenderedAmount: number;
  changeAmount: number;
  keptAmount: number;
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
  totalOwed: number;
  totalSettled: number;
  outstandingBalance: number;
  payments: CustomerReceiptPayment[];
}
