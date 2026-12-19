/**
 * Customer receipt read: returns the frozen issued receipt for a settled
 * staff tab, always marked as a reprint. Reading before settlement is a state
 * conflict; a missing tab is not found.
 */
import { Types } from "mongoose";
import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";
import CustomerDocument from "../models/customerDocument.ts";
import { loadReadableDocumentTarget } from "./loadReadableDocumentTarget.ts";

export type ReadCustomerReceiptFailureReason =
  | "not_found"
  | "no_receipt"
  | "forbidden";

export type ReadCustomerReceiptResult =
  | { ok: true; receipt: ICustomerReceipt }
  | { ok: false; reason: ReadCustomerReceiptFailureReason };

export async function readCustomerReceipt(params: {
  salesInstanceId: Types.ObjectId;
  actorUserId: string;
}): Promise<ReadCustomerReceiptResult> {
  const target = await loadReadableDocumentTarget(params);
  if (!target.ok) return target;

  const snapshot = await CustomerDocument.findOne({
    salesInstanceId: target.instance._id,
    kind: "receipt",
    status: "active",
  })
    .select("body")
    .lean<{ body: ICustomerReceipt } | null>();
  if (!snapshot) return { ok: false, reason: "no_receipt" };

  return {
    ok: true,
    receipt: { ...snapshot.body, copyKind: "reprint" },
  };
}
