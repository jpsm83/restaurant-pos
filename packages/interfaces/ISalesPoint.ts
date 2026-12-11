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
