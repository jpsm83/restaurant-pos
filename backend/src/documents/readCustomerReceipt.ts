/**
 * Customer receipt read: returns the frozen issued receipt for a settled
 * staff tab, always marked as a reprint. Reading before settlement is a state
 * conflict; a missing tab is not found.
 */
import { Types } from "mongoose";
import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";
import { meetsBusinessLayer } from "../access/requireBusinessLayer.ts";
import { resolveEffectiveAccess } from "../access/resolveEffectiveAccess.ts";
import CustomerDocument from "../models/customerDocument.ts";
import SalesInstance from "../models/salesInstance.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";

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
  const instance = await SalesInstance.findOne(
    withSoftDeleteFilter({ _id: params.salesInstanceId }),
  )
    .select("businessId")
    .lean<{ businessId: Types.ObjectId } | null>();

  if (!instance) return { ok: false, reason: "not_found" };

  const access = await resolveEffectiveAccess({
    userId: params.actorUserId,
    businessId: String(instance.businessId),
  });
  if (!meetsBusinessLayer(access, "employee")) {
    return { ok: false, reason: "forbidden" };
  }

  const snapshot = await CustomerDocument.findOne({
    salesInstanceId: params.salesInstanceId,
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
