/**
 * Zero-owed close act: the tab's responsible employee closes an
 * employee-opened staff tab whose bill owes exactly nothing — every line
 * voided, invited, or discounted away. This is a dedicated act, not a
 * zero-amount Payment: it creates no Payment document and shares the
 * covered-bill close tail with the payment path. Drafts must be sent or
 * removed first, and at least one committed order must be on the tab, so
 * an empty tab never closes through here. A tab that recorded a partial
 * payment before its lines were voided down to zero still closes here:
 * the act creates no Payment, it does not require that none exists
 * (any positive payment would exceed the zero outstanding balance, so
 * such a tab could otherwise never close).
 */
import type { ClientSession, Types } from "mongoose";
import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";
import Order from "../models/order.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import {
  isOnDutyEmployee,
  isResponsibleEmployee,
  lockStaffTab,
} from "../salesInstances/lockStaffTab.ts";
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
      receiptNumber: number;
      receipt: ICustomerReceipt;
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

export default async function closeZeroOwedBill(
  params: CloseZeroOwedBillParams,
): Promise<CloseZeroOwedBillResult> {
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

  // Responsible-only close, as with a covering payment: admin/owner actors
  // get no exemption, responsibility moves by handover first.
  if (!isResponsibleEmployee(instance, actorUserId)) {
    return { ok: false, reason: "not_responsible" };
  }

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
  const issued = await closeCoveredBill({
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
    receiptNumber: issued.receiptNumber,
    receipt: issued.receipt,
    ...balance,
  };
}
