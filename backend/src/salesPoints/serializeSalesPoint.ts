/**
 * Project a stored sales point into the Manage authoring view.
 */
import { Types } from "mongoose";
import type {
  ISalesPoint,
  SalesPointView,
} from "restaurant-pos-packages/interfaces/ISalesPoint";

export type StoredSalesPoint = ISalesPoint & { _id: Types.ObjectId };

export function serializeSalesPoint(doc: StoredSalesPoint): SalesPointView {
  return {
    id: String(doc._id),
    salesPointName: doc.salesPointName,
    salesPointType: doc.salesPointType ?? "",
    selfOrdering: doc.selfOrdering === true,
    qrCode: doc.qrCode ?? "",
    businessId: String(doc.businessId),
    deleted: doc.deleted === true,
  };
}
