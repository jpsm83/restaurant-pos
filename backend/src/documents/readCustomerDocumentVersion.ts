/**
 * Staff-tab read of one issued customer document version, active or
 * superseded. Keeps prior snapshots retrievable on file after a reopened-day
 * replacement, with their lifecycle status and successor number.
 */
import type { Types } from "mongoose";
import type { DocumentKind } from "restaurant-pos-packages/enums";
import type {
  CustomerDocumentStatus,
  ICustomerDocumentVersion,
} from "restaurant-pos-packages/interfaces/ICustomerDocument";
import type { ICustomerBill } from "restaurant-pos-packages/interfaces/ICustomerBill";
import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";

import CustomerDocument from "../models/customerDocument.ts";
import { withSupersedesMarker } from "./customerDocumentSnapshot.ts";
import { loadReadableDocumentTarget } from "./loadReadableDocumentTarget.ts";

export type ReadCustomerDocumentVersionFailureReason =
  | "not_found"
  | "forbidden"
  | "document_not_found";

export type ReadCustomerDocumentVersionResult =
  | { ok: true; version: ICustomerDocumentVersion }
  | { ok: false; reason: ReadCustomerDocumentVersionFailureReason };

export async function readCustomerDocumentVersion(params: {
  salesInstanceId: Types.ObjectId;
  actorUserId: string;
  kind: DocumentKind;
  number: number;
}): Promise<ReadCustomerDocumentVersionResult> {
  const target = await loadReadableDocumentTarget(params);
  if (!target.ok) return target;

  const snapshot = await CustomerDocument.findOne({
    salesInstanceId: target.instance._id,
    kind: params.kind,
    number: params.number,
  })
    .select("kind number status supersedesNumber supersededByNumber body")
    .lean<{
      kind: DocumentKind;
      number: number;
      status: CustomerDocumentStatus;
      supersedesNumber?: number;
      supersededByNumber?: number;
      body: ICustomerBill | ICustomerReceipt;
    } | null>();
  if (!snapshot) return { ok: false, reason: "document_not_found" };

  return {
    ok: true,
    version: {
      kind: snapshot.kind,
      number: snapshot.number,
      status: snapshot.status,
      ...(snapshot.supersedesNumber != null
        ? { supersedesNumber: snapshot.supersedesNumber }
        : {}),
      ...(snapshot.supersededByNumber != null
        ? { supersededByNumber: snapshot.supersededByNumber }
        : {}),
      body: {
        ...withSupersedesMarker(snapshot.body, snapshot.supersedesNumber),
        copyKind: "reprint",
      },
    },
  };
}
