/**
 * Customer bill read: returns the live required-content bill for a staff tab
 * that already has a bill number, always marked as a reprint, or the frozen
 * final bill snapshot once the tab has settled. Reading before any Bill
 * request is a state conflict; a missing tab is not found.
 */
import { Types } from "mongoose";
import type { ICustomerBill } from "restaurant-pos-packages/interfaces/ICustomerBill";
import CustomerDocument from "../models/customerDocument.ts";
import { buildCustomerBill } from "./buildCustomerBill.ts";
import { loadReadableDocumentTarget } from "./loadReadableDocumentTarget.ts";

export type ReadCustomerBillFailureReason =
  | "not_found"
  | "no_bill"
  | "forbidden";

export type ReadCustomerBillResult =
  | { ok: true; bill: ICustomerBill }
  | { ok: false; reason: ReadCustomerBillFailureReason };

export async function readCustomerBill(params: {
  salesInstanceId: Types.ObjectId;
  actorUserId: string;
}): Promise<ReadCustomerBillResult> {
  const target = await loadReadableDocumentTarget(params);
  if (!target.ok) return target;
  const { instance } = target;
  if (instance.billNumber == null) return { ok: false, reason: "no_bill" };

  // Once settled, the final bill snapshot is frozen; later reads return the
  // same number and body marked as a reprint, independent of live edits.
  const snapshot = await CustomerDocument.findOne({
    salesInstanceId: instance._id,
    kind: "bill",
    status: "active",
  })
    .select("body")
    .lean<{ body: ICustomerBill } | null>();
  if (snapshot) {
    return {
      ok: true,
      bill: { ...snapshot.body, copyKind: "reprint" },
    };
  }

  const bill = await buildCustomerBill({
    salesInstance: {
      _id: instance._id,
      businessId: instance.businessId,
      salesPointId: instance.salesPointId,
      billNumber: instance.billNumber,
      billRequestedAt: instance.billRequestedAt,
    },
    copyKind: "reprint",
    session: null,
  });
  return { ok: true, bill };
}
