import type { Types } from "mongoose";

export interface ISalesInstance {
  _id?: Types.ObjectId;
  dailyReferenceNumber?: number;
  /** Server-owned business-local calendar work day (YYYY-MM-DD) the instance opened in. */
  workDay?: string;
  salesPointId: Types.ObjectId;
  guests: number;
  salesInstanceStatus: string;
  reservationId?: Types.ObjectId;
  openedByUserId?: Types.ObjectId;
  openedAsRole?: "employee" | "customer";
  responsibleByUserId?: Types.ObjectId;
  businessId: Types.ObjectId;
  clientName?: string;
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
  deleted?: boolean;
  deletedAt?: Date;
  deletedBy?: Types.ObjectId;
}
