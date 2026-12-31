/**
 * Shared staff-tab guards for the bill acts and settlement: locking a tab
 * for a transaction, the on-duty employee check, and the responsible-
 * employee identity. Every act that can move or close a tab starts here
 * so the lock pattern and the guard semantics cannot drift between them.
 */
import type { ClientSession, Types } from "mongoose";
import type { SalesInstanceStatus } from "restaurant-pos-packages/schemas/salesInstances";
import getEffectiveUserRoleAtTime from "../auth/getEffectiveUserRoleAtTime.ts";
import SalesInstance from "../models/salesInstance.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";

/** The staff-tab fields the bill acts and settlement read under lock. */
export interface LockedStaffTab {
  _id: Types.ObjectId;
  businessId: Types.ObjectId;
  salesPointId?: Types.ObjectId;
  dailyReferenceNumber?: number;
  workDay?: string;
  createdAt?: Date;
  salesInstanceStatus: SalesInstanceStatus;
  openedAsRole?: "employee" | "customer";
  responsibleByUserId?: Types.ObjectId;
  reservationId?: Types.ObjectId;
  billNumber?: number;
  billRequestedAt?: Date;
}

/**
 * Lock the sales instance for the caller's transaction by touching its
 * updatedAt: concurrent acts on the tab serialize, so the last commit
 * sees every earlier act. Returns null when the tab does not exist (or
 * is soft-deleted).
 */
export async function lockStaffTab(params: {
  salesInstanceId: Types.ObjectId;
  session: ClientSession;
  now: Date;
}): Promise<LockedStaffTab | null> {
  const { salesInstanceId, session, now } = params;
  return SalesInstance.findOneAndUpdate(
    withSoftDeleteFilter({ _id: salesInstanceId }),
    { $set: { updatedAt: now } },
    { session, returnDocument: "after" },
  )
    .select(
      "businessId salesPointId dailyReferenceNumber workDay createdAt salesInstanceStatus openedAsRole responsibleByUserId reservationId billNumber billRequestedAt",
    )
    .lean<LockedStaffTab | null>();
}

/** Whether the user is an on-duty employee at the business right now. */
export async function isOnDutyEmployee(params: {
  userId: Types.ObjectId;
  businessId: Types.ObjectId;
  now: Date;
  session: ClientSession;
}): Promise<boolean> {
  const { userId, businessId, now, session } = params;
  return (
    (await getEffectiveUserRoleAtTime({
      userId,
      businessId,
      now,
      session,
    })) === "employee"
  );
}

/** Whether the actor is the tab's responsible employee. */
export function isResponsibleEmployee(
  tab: Pick<LockedStaffTab, "responsibleByUserId">,
  actorUserId: Types.ObjectId,
): boolean {
  return (
    tab.responsibleByUserId !== undefined &&
    String(tab.responsibleByUserId) === String(actorUserId)
  );
}
