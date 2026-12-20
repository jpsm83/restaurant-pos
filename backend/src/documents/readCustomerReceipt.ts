/**
 * Customer receipt read: returns the active frozen receipt for a settled
 * staff tab (original or its latest replacement), always marked as a reprint.
 * Reading before settlement is a state conflict; a missing tab is not found.
 */
import type { Types } from "mongoose";
import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";
import { loadReadableDocumentTarget } from "./loadReadableDocumentTarget.ts";
import { readActiveDocumentBody } from "./readActiveDocumentBody.ts";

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

  const frozen = await readActiveDocumentBody<ICustomerReceipt>(
    target.instance._id,
    "receipt",
  );
  if (!frozen) return { ok: false, reason: "no_receipt" };

  return { ok: true, receipt: { ...frozen, copyKind: "reprint" } };
}
