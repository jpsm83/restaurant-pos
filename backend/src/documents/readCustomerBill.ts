/**
 * Customer bill read: returns the live required-content bill for a staff tab
 * that already has a bill number, always marked as a reprint. Reading before
 * any Bill request is a state conflict; a missing tab is not found.
 */
import { Types } from "mongoose";
import type { ICustomerBill } from "restaurant-pos-packages/interfaces/ICustomerBill";
import { meetsBusinessLayer } from "../access/requireBusinessLayer.ts";
import { resolveEffectiveAccess } from "../access/resolveEffectiveAccess.ts";
import CustomerDocument from "../models/customerDocument.ts";
import SalesInstance from "../models/salesInstance.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import {
  buildCustomerBill,
  type CustomerBillSalesInstance,
} from "./buildCustomerBill.ts";

export type ReadCustomerBillFailureReason =
  | "not_found"
  | "no_bill"
  | "forbidden";

export type ReadCustomerBillResult =
  | { ok: true; bill: ICustomerBill }
  | { ok: false; reason: ReadCustomerBillFailureReason };

type StoredInstance = Omit<CustomerBillSalesInstance, "billNumber"> & {
  billNumber?: number;
};

export async function readCustomerBill(params: {
  salesInstanceId: Types.ObjectId;
  actorUserId: string;
}): Promise<ReadCustomerBillResult> {
  const instance = await SalesInstance.findOne(
    withSoftDeleteFilter({ _id: params.salesInstanceId }),
  )
    .select("businessId salesPointId billNumber billRequestedAt")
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
