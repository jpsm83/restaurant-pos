/**
 * Shared issued-document snapshot record and body projection.
 *
 * Initial issuance and replacement both persist the same immutable snapshot
 * shape; reads and copies project the top-level supersedes marker into the
 * frozen document body so every current representation carries it.
 */
import type { Types } from "mongoose";
import type { DocumentKind } from "restaurant-pos-packages/enums";
import type { ICustomerBill } from "restaurant-pos-packages/interfaces/ICustomerBill";
import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";

export interface CustomerDocumentRecord {
  businessId: Types.ObjectId;
  salesInstanceId: Types.ObjectId;
  kind: DocumentKind;
  number: number;
  status: "active";
  issuedAt: Date;
  workDay: string;
  timezone: string;
  dailyReferenceNumber?: number;
  supersedesNumber?: number;
  linkedUserId?: Types.ObjectId;
  body: ICustomerBill | ICustomerReceipt;
}

export function buildCustomerDocumentRecord(params: {
  businessId: Types.ObjectId;
  salesInstanceId: Types.ObjectId;
  kind: DocumentKind;
  number: number;
  dailyReferenceNumber?: number;
  supersedesNumber?: number;
  linkedUserId?: Types.ObjectId;
  body: ICustomerBill | ICustomerReceipt;
}): CustomerDocumentRecord {
  const { body } = params;
  return {
    businessId: params.businessId,
    salesInstanceId: params.salesInstanceId,
    kind: params.kind,
    number: params.number,
    status: "active",
    issuedAt: new Date(body.issuedAt),
    workDay: body.workDay,
    timezone: body.timezone,
    dailyReferenceNumber: params.dailyReferenceNumber,
    ...(params.supersedesNumber !== undefined
      ? { supersedesNumber: params.supersedesNumber }
      : {}),
    ...(params.linkedUserId ? { linkedUserId: params.linkedUserId } : {}),
    body,
  };
}

/** Attach a replacement's prior-number marker to its frozen body. */
export function withSupersedesMarker<
  T extends ICustomerBill | ICustomerReceipt,
>(body: T, supersedesNumber?: number): T {
  return supersedesNumber != null
    ? { ...body, supersedesNumber }
    : body;
}
