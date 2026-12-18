/**
 * Request-bill act: an on-duty employee moves an employee-opened staff tab
 * from Occupied to Bill. The move is forward-only and idempotent — asking
 * again while already in Bill succeeds as a no-op — and a Closed tab is
 * refused. The client never sets the instance status directly; this act is
 * the only path into Bill.
 */
import type { ClientSession, Types } from "mongoose";
import getEffectiveUserRoleAtTime from "../auth/getEffectiveUserRoleAtTime.ts";
import SalesInstance from "../models/salesInstance.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";

export interface RequestBillParams {
  salesInstanceId: Types.ObjectId;
  actorUserId: Types.ObjectId;
  session: ClientSession;
  now?: Date;
}

export type RequestBillResult =
  | { ok: true; salesInstanceId: Types.ObjectId; salesInstanceStatus: "Bill" }
  | {
      ok: false;
      reason:
        | "not_found"
        | "not_on_duty"
        | "closed"
        | "not_staff_tab"
        | "invalid_status";
    };

interface StaffTabForRequestBill {
  _id: Types.ObjectId;
  businessId: Types.ObjectId;
  salesInstanceStatus: string;
  openedAsRole?: string;
}

export default async function requestBill(
  params: RequestBillParams,
): Promise<RequestBillResult> {
  const { session, salesInstanceId, actorUserId } = params;
  const now = params.now ?? new Date();

  // Lock the sales instance for the transaction by touching its updatedAt,
  // the same pattern settlement uses, so concurrent acts on the tab
  // serialize.
  const instance = await SalesInstance.findOneAndUpdate(
    withSoftDeleteFilter({ _id: salesInstanceId }),
    { $set: { updatedAt: now } },
    { session, returnDocument: "after" },
  )
    .select("businessId salesInstanceStatus openedAsRole")
    .lean<StaffTabForRequestBill | null>();

  if (!instance) return { ok: false, reason: "not_found" };

  const onDuty =
    (await getEffectiveUserRoleAtTime({
      userId: actorUserId,
      businessId: instance.businessId,
      now,
      session,
    })) === "employee";
  if (!onDuty) return { ok: false, reason: "not_on_duty" };

  if (instance.salesInstanceStatus === "Closed") {
    return { ok: false, reason: "closed" };
  }
  if (instance.openedAsRole !== "employee") {
    return { ok: false, reason: "not_staff_tab" };
  }
  if (instance.salesInstanceStatus === "Bill") {
    return {
      ok: true,
      salesInstanceId: instance._id,
      salesInstanceStatus: "Bill",
    };
  }
  if (instance.salesInstanceStatus !== "Occupied") {
    return { ok: false, reason: "invalid_status" };
  }

  const moved = await SalesInstance.updateOne(
    withSoftDeleteFilter({
      _id: instance._id,
      salesInstanceStatus: "Occupied",
    }),
    { $set: { salesInstanceStatus: "Bill" } },
    { session },
  );
  if (moved.modifiedCount !== 1) {
    throw new Error("Failed to move sales instance to Bill!");
  }

  return {
    ok: true,
    salesInstanceId: instance._id,
    salesInstanceStatus: "Bill",
  };
}
