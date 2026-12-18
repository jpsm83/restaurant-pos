/**
 * Zero-owed close act: the tab's responsible employee closes an
 * employee-opened staff tab whose bill owes exactly nothing — every line
 * voided, invited, or discounted away. This is a dedicated act, not a
 * zero-amount Payment: it creates no Payment document and shares the
 * covered-bill close tail with the payment path. Drafts must be sent or
 * removed first, and at least one committed order must be on the tab, so
 * an empty tab never closes through here.
 */
import type { ClientSession, Types } from "mongoose";
import getEffectiveUserRoleAtTime from "../auth/getEffectiveUserRoleAtTime.ts";
import Order from "../models/order.ts";
import SalesInstance from "../models/salesInstance.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { readBillBalance, type BillBalance } from "./billBalance.ts";
import { closeCoveredBill } from "./closeCoveredBill.ts";
import { loadSettlementTaxContext } from "./settlementTax.ts";

export interface CloseZeroOwedBillParams {
  salesInstanceId: Types.ObjectId;
  actorUserId: Types.ObjectId;
  session: ClientSession;
  now?: Date;
}

export type CloseZeroOwedBillResult =
  | ({
      ok: true;
      salesInstanceId: Types.ObjectId;
      salesInstanceStatus: "Closed";
    } & BillBalance)
  | {
      ok: false;
      reason:
        | "not_found"
        | "not_on_duty"
        | "closed"
        | "not_staff_tab"
        | "not_responsible"
        | "drafts_present"
        | "no_committed_orders"
        | "outstanding_not_zero";
    };

interface StaffTabForClose {
  _id: Types.ObjectId;
  businessId: Types.ObjectId;
  salesInstanceStatus: string;
  openedAsRole?: string;
  responsibleByUserId?: Types.ObjectId;
  reservationId?: Types.ObjectId;
}

export default async function closeZeroOwedBill(
  params: CloseZeroOwedBillParams,
): Promise<CloseZeroOwedBillResult> {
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
    .select(
      "businessId salesInstanceStatus openedAsRole responsibleByUserId reservationId",
    )
    .lean<StaffTabForClose | null>();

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

  // Responsible-only close, as with a covering payment: admin/owner actors
  // get no exemption, responsibility moves by handover first.
  const isResponsible =
    instance.responsibleByUserId !== undefined &&
    String(instance.responsibleByUserId) === String(actorUserId);
  if (!isResponsible) return { ok: false, reason: "not_responsible" };

  const draftCount = await Order.countDocuments(
    withSoftDeleteFilter({
      salesInstanceId: instance._id,
      orderStatus: "Draft",
    }),
  ).session(session);
  if (draftCount > 0) return { ok: false, reason: "drafts_present" };

  const committedCount = await Order.countDocuments(
    withSoftDeleteFilter({
      salesInstanceId: instance._id,
      batchId: { $exists: true, $ne: null },
    }),
  ).session(session);
  if (committedCount === 0) {
    return { ok: false, reason: "no_committed_orders" };
  }

  const balance = await readBillBalance(instance._id, session);
  if (balance.outstandingBalance !== 0) {
    return { ok: false, reason: "outstanding_not_zero" };
  }

  const taxContext = await loadSettlementTaxContext(
    instance.businessId,
    session,
  );
  await closeCoveredBill({
    instance,
    closedByUserId: actorUserId,
    now,
    session,
    taxContext,
  });

  return {
    ok: true,
    salesInstanceId: instance._id,
    salesInstanceStatus: "Closed",
    ...balance,
  };
}
