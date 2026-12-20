/**
 * Capture or update the optional customer receipt email on an open staff tab
 * once its bill number exists. Any on-duty employee may capture it; the act
 * stores a normalized address server-side with no account lookup and no
 * account-match response fields.
 */
import type { ClientSession, Types } from "mongoose";
import { normalizeEmail } from "restaurant-pos-packages/schemas/primitives";
import SalesInstance from "../models/salesInstance.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { isOnDutyEmployee, lockStaffTab } from "../salesInstances/lockStaffTab.ts";

export interface CaptureCustomerReceiptEmailParams {
  salesInstanceId: Types.ObjectId;
  actorUserId: Types.ObjectId;
  email: string | null;
  session: ClientSession;
  now?: Date;
}

export type CaptureCustomerReceiptEmailResult =
  | {
      ok: true;
      salesInstanceId: Types.ObjectId;
      customerReceiptEmail: string | null;
    }
  | {
      ok: false;
      reason:
        | "not_found"
        | "not_on_duty"
        | "closed"
        | "not_staff_tab"
        | "no_bill";
    };

export default async function captureCustomerReceiptEmail(
  params: CaptureCustomerReceiptEmailParams,
): Promise<CaptureCustomerReceiptEmailResult> {
  const { session, salesInstanceId, actorUserId } = params;
  const now = params.now ?? new Date();
  const normalizedEmail =
    params.email === null ? null : normalizeEmail(params.email);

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
  if (instance.billNumber == null) {
    return { ok: false, reason: "no_bill" };
  }

  const update =
    normalizedEmail === null
      ? { $unset: { customerReceiptEmail: "" } }
      : { $set: { customerReceiptEmail: normalizedEmail } };
  const stored = await SalesInstance.updateOne(
    withSoftDeleteFilter({
      _id: instance._id,
      salesInstanceStatus: { $ne: "Closed" },
    }),
    update,
    { session },
  );
  if (stored.matchedCount !== 1) {
    throw new Error("Failed to store customer receipt email!");
  }

  return {
    ok: true,
    salesInstanceId: instance._id,
    customerReceiptEmail: normalizedEmail,
  };
}
