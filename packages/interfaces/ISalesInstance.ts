import type { Types } from "mongoose";

export interface ISalesInstance {
  _id?: Types.ObjectId;
  dailyReferenceNumber?: number;
  salesPointId: Types.ObjectId;
  guests: number;
  salesInstanceStatus: string;
  reservationId?: Types.ObjectId;
  openedByUserId?: Types.ObjectId;
  openedAsRole?: "employee" | "customer";
  responsibleByUserId?: Types.ObjectId;
  businessId: Types.ObjectId;
  clientName?: string;
  /**
   * Server-side attempt identity for customer self-order and delivery payment
   * acceptance, derived from the accepted `Idempotency-Key`. Unique across
   * active and soft-deleted sittings so a retry cannot open another.
   */
  paymentId?: string;
  /**
   * Request fingerprint that produced the sitting's payment attempt identity,
   * so a reused key with a different request still conflicts after rail expiry.
   */
  paymentAttemptFingerprint?: string;
  closedByUserId?: Types.ObjectId;
  /** Set when this bill changes after its work day has been closed and reopened. */
  edited?: boolean;
  /** Active lifelong per-Business bill number, assigned on first Bill request. */
  billNumber?: number;
  /** When the bill number was first issued. */
  billRequestedAt?: Date;
  /** Active lifelong per-Business receipt number, assigned at full settlement. */
  receiptNumber?: number;
  /** When the receipt was issued (full settlement). */
  receiptIssuedAt?: Date;
  /**
   * Optional staff-captured customer receipt email. Server-owned, normalized,
   * and hidden from generic reads and customer projections.
   */
  customerReceiptEmail?: string;
  deleted?: boolean;
  deletedAt?: Date;
  deletedBy?: Types.ObjectId;
}
