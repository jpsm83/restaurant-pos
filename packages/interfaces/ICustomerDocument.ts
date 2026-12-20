import type { DocumentKind } from "../enums.ts";
import type { ICustomerBill } from "./ICustomerBill.ts";
import type { ICustomerReceipt } from "./ICustomerReceipt.ts";

/** Lifecycle state of one issued document version kept on file. */
export type CustomerDocumentStatus = "active" | "superseded";

/**
 * One issued customer document version on file, active or superseded, with
 * its replacement markers and frozen body.
 */
export interface ICustomerDocumentVersion {
  kind: DocumentKind;
  number: number;
  status: CustomerDocumentStatus;
  supersedesNumber?: number;
  supersededByNumber?: number;
  body: ICustomerBill | ICustomerReceipt;
}
