import type { Types } from "mongoose";

/** Valid values for salesPointType come from salesPointTypeEnums (including "delivery"). */
export interface ISalesPoint {
  salesPointName: string;
  salesPointType?: string;
  selfOrdering: boolean;
  qrCode?: string;
  businessId: Types.ObjectId;
  deleted?: boolean;
  deletedAt?: Date;
  deletedBy?: Types.ObjectId;
}

/** Client-facing projection of a served sales point for Manage authoring. */
export interface SalesPointView {
  id: string;
  salesPointName: string;
  salesPointType: string;
  selfOrdering: boolean;
  qrCode: string;
  businessId: string;
  /** True when the point is soft-deleted; only authoring reads surface these. */
  deleted: boolean;
}

/**
 * Client-facing projection of a served sales point for the Service → POS
 * open-tab surface. Carries derived availability instead of the authoring QR
 * and soft-delete fields: Delivery and Kiosk points and soft-deleted points
 * never appear in this list.
 */
/** The open staff tab sitting on an occupied point, for the POS handover entry. */
export interface PosOpenTabView {
  salesInstanceId: string;
  responsibleByUserId: string;
  /** Display name of the responsible employee, when resolvable. */
  responsibleEmployeeName?: string;
}

export interface PosSalesPointView {
  id: string;
  salesPointName: string;
  salesPointType: string;
  selfOrdering: boolean;
  /** Derived: true when no non-Closed staff tab sits on the point. */
  available: boolean;
  /** Present only when the point is occupied by an open staff tab. */
  openTab?: PosOpenTabView;
}
