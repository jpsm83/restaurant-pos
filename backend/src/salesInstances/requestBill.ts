/**
 * Request-bill act: an on-duty employee moves an employee-opened staff tab
 * from Occupied to Bill. The move is forward-only and idempotent — asking
 * again while already in Bill succeeds as a no-op — and a Closed tab is
 * refused. The client never sets the instance status directly; this act is
 * the only path into Bill.
 */
import type { ClientSession, Types } from "mongoose";
import SalesInstance from "../models/salesInstance.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { isOnDutyEmployee, lockStaffTab } from "./lockStaffTab.ts";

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

export default async function requestBill(
  params: RequestBillParams,
): Promise<RequestBillResult> {
  const { session, salesInstanceId, actorUserId } = params;
  const now = params.now ?? new Date();

  const instance = await lockStaffTab({ salesInstanceId, session, now });

  if (!instance) return { ok: false, reason: "not_found" };

  const onDuty = await isOnDutyEmployee({
    userId: actorUserId,
    businessId: instance.businessId,
    now,
    session,
  });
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
