/**
 * Customer bill read: returns the live required-content bill for a staff tab
 * that already has a bill number, always marked as a reprint. Reading before
 * any Bill request is a state conflict; a missing tab is not found.
 */
import { Types } from "mongoose";
import type { ICustomerBill } from "restaurant-pos-packages/interfaces/ICustomerBill";
import SalesInstance from "../models/salesInstance.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { resolveEffectiveAccess } from "../access/resolveEffectiveAccess.ts";
import { meetsBusinessLayer } from "../access/requireBusinessLayer.ts";
import { buildCustomerBill } from "./buildCustomerDocuments.ts";

export type ReadCustomerBillResult =
  | { ok: true; bill: ICustomerBill }
  | { ok: false; reason: "not_found" | "no_bill" | "forbidden" };

interface StoredInstance {
  _id: Types.ObjectId;
  businessId: Types.ObjectId;
  salesPointId?: Types.ObjectId;
  dailyReferenceNumber?: number;
  billNumber?: number;
  billRequestedAt?: Date;
}

export async function readCustomerBill(params: {
  salesInstanceId: Types.ObjectId;
  actorUserId: string;
}): Promise<ReadCustomerBillResult> {
  const instance = await SalesInstance.findOne(
    withSoftDeleteFilter({ _id: params.salesInstanceId }),
  )
    .select(
      "businessId salesPointId dailyReferenceNumber billNumber billRequestedAt",
    )
    .lean<StoredInstance | null>();

  if (!instance) return { ok: false, reason: "not_found" };

  const access = await resolveEffectiveAccess({
    userId: params.actorUserId,
    businessId: String(instance.businessId),
  });
  if (!meetsBusinessLayer(access, "employee")) {
    return { ok: false, reason: "forbidden" };
  }
  if (instance.billNumber == null) return { ok: false, reason: "no_bill" };

  const bill = await buildCustomerBill({
    salesInstance: {
      _id: instance._id,
      businessId: instance.businessId,
      salesPointId: instance.salesPointId,
      dailyReferenceNumber: instance.dailyReferenceNumber,
      billNumber: instance.billNumber,
      billRequestedAt: instance.billRequestedAt,
    },
    copyKind: "reprint",
  });
  return { ok: true, bill };
}
