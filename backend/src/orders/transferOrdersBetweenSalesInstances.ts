/**
 * Receiver-pull order transfer: the destination tab's responsible employee
 * pulls selected drafts, whole sent batches, or a source tab's full contents
 * into their own tab in one atomic act — no source approval and no pending
 * state. A sent batch moves whole (every order, its identification code via
 * the batch row, and its fulfilment slices together), so a batch is never
 * split across tabs, and only a manager-and-above receiver may pull sent
 * work. Sent and full-contents pulls are refused once the source tab has
 * recorded payments, and Paid lines never move. Both tabs are locked for the
 * transaction, so the move and both bill balances derive from the same
 * committed state; the caller dispatches the source-responsible notification
 * after commit.
 */
import type { ClientSession, Types } from "mongoose";
import type { TransferOrdersMode } from "restaurant-pos-packages/schemas/salesInstances";
import { resolveEffectiveAccess } from "../access/resolveEffectiveAccess.ts";
import { meetsBusinessLayer } from "../access/requireBusinessLayer.ts";
import Batch from "../models/batch.ts";
import Order from "../models/order.ts";
import Payment from "../models/payment.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { readBillBalances, type BillBalance } from "../payments/billBalance.ts";
import {
  isOnDutyEmployee,
  isResponsibleEmployee,
  lockStaffTab,
  type LockedStaffTab,
} from "../salesInstances/lockStaffTab.ts";

export interface TransferOrdersBetweenSalesInstancesParams {
  destinationSalesInstanceId: Types.ObjectId;
  sourceSalesInstanceId: Types.ObjectId;
  actorUserId: Types.ObjectId;
  mode: TransferOrdersMode;
  orderIds?: readonly Types.ObjectId[];
  batchIds?: readonly Types.ObjectId[];
  session: ClientSession;
  now?: Date;
}

export type TransferOrdersBetweenSalesInstancesResult =
  | {
      ok: true;
      businessId: Types.ObjectId;
      sourceSalesInstanceId: Types.ObjectId;
      destinationSalesInstanceId: Types.ObjectId;
      sourceSalesPointId?: Types.ObjectId;
      sourceResponsibleByUserId?: Types.ObjectId;
      movedOrderCount: number;
      movedBatchCount: number;
      sourceBalance: BillBalance;
      destinationBalance: BillBalance;
    }
  | {
      ok: false;
      reason:
        | "not_found"
        | "not_on_duty"
        | "same_tab"
        | "cross_business"
        | "closed"
        | "not_staff_tab"
        | "not_responsible"
        | "receiver_not_manager"
        | "source_has_payments"
        | "paid_lines"
        | "invalid_selection";
    };

function uniqueIds(ids: readonly Types.ObjectId[]): Types.ObjectId[] {
  const seen = new Set<string>();
  const unique: Types.ObjectId[] = [];
  for (const id of ids) {
    const key = String(id);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(id);
  }
  return unique;
}

export default async function transferOrdersBetweenSalesInstances(
  params: TransferOrdersBetweenSalesInstancesParams,
): Promise<TransferOrdersBetweenSalesInstancesResult> {
  const {
    destinationSalesInstanceId,
    sourceSalesInstanceId,
    actorUserId,
    mode,
    session,
  } = params;
  const now = params.now ?? new Date();

  if (String(destinationSalesInstanceId) === String(sourceSalesInstanceId)) {
    return { ok: false, reason: "same_tab" };
  }

  // Lock both tabs in id order so concurrent pulls in opposite directions
  // serialize instead of deadlocking.
  const lockOrder = [destinationSalesInstanceId, sourceSalesInstanceId].sort(
    (a, b) => (String(a) < String(b) ? -1 : 1),
  );
  const lockedById = new Map<string, LockedStaffTab>();
  for (const id of lockOrder) {
    const tab = await lockStaffTab({ salesInstanceId: id, session, now });
    if (!tab) return { ok: false, reason: "not_found" };
    lockedById.set(String(tab._id), tab);
  }
  const destination = lockedById.get(String(destinationSalesInstanceId))!;
  const source = lockedById.get(String(sourceSalesInstanceId))!;

  if (String(source.businessId) !== String(destination.businessId)) {
    return { ok: false, reason: "cross_business" };
  }

  const onDuty = await isOnDutyEmployee({
    userId: actorUserId,
    businessId: destination.businessId,
    now,
    session,
  });
  if (!onDuty) return { ok: false, reason: "not_on_duty" };

  if (
    destination.salesInstanceStatus === "Closed" ||
    source.salesInstanceStatus === "Closed"
  ) {
    return { ok: false, reason: "closed" };
  }
  if (
    destination.openedAsRole !== "employee" ||
    source.openedAsRole !== "employee"
  ) {
    return { ok: false, reason: "not_staff_tab" };
  }

  if (!isResponsibleEmployee(destination, actorUserId)) {
    return { ok: false, reason: "not_responsible" };
  }

  if (mode !== "drafts") {
    const access = await resolveEffectiveAccess({
      userId: String(actorUserId),
      businessId: String(destination.businessId),
      now,
      session,
    });
    if (!meetsBusinessLayer(access, "manager")) {
      return { ok: false, reason: "receiver_not_manager" };
    }
    const paymentCount = await Payment.countDocuments(
      withSoftDeleteFilter({ salesInstanceId: source._id }),
    ).session(session);
    if (paymentCount > 0) {
      return { ok: false, reason: "source_has_payments" };
    }
  }

  let movedOrderIds: Types.ObjectId[] = [];
  let movedBatchIds: Types.ObjectId[] = [];

  if (mode === "drafts") {
    const ids = uniqueIds(params.orderIds ?? []);
    if (ids.length === 0) return { ok: false, reason: "invalid_selection" };
    const drafts = await Order.find(
      withSoftDeleteFilter({
        _id: { $in: ids },
        salesInstanceId: source._id,
      }),
    )
      .select("_id orderStatus billingStatus")
      .session(session)
      .lean<{ _id: Types.ObjectId; orderStatus?: string; billingStatus?: string }[]>();
    if (
      drafts.length !== ids.length ||
      drafts.some((order) => order.orderStatus !== "Draft")
    ) {
      return { ok: false, reason: "invalid_selection" };
    }
    if (drafts.some((order) => order.billingStatus === "Paid")) {
      return { ok: false, reason: "paid_lines" };
    }
    movedOrderIds = drafts.map((order) => order._id);
  } else if (mode === "batches") {
    const ids = uniqueIds(params.batchIds ?? []);
    if (ids.length === 0) return { ok: false, reason: "invalid_selection" };
    const batches = await Batch.find(
      withSoftDeleteFilter({
        _id: { $in: ids },
        salesInstanceId: source._id,
      }),
    )
      .select("_id")
      .session(session)
      .lean<{ _id: Types.ObjectId }[]>();
    if (batches.length !== ids.length) {
      return { ok: false, reason: "invalid_selection" };
    }
    const orders = await Order.find(
      withSoftDeleteFilter({
        salesInstanceId: source._id,
        batchId: { $in: ids },
      }),
    )
      .select("_id billingStatus")
      .session(session)
      .lean<{ _id: Types.ObjectId; billingStatus?: string }[]>();
    if (orders.some((order) => order.billingStatus === "Paid")) {
      return { ok: false, reason: "paid_lines" };
    }
    movedBatchIds = ids;
    movedOrderIds = orders.map((order) => order._id);
  } else {
    const drafts = await Order.find(
      withSoftDeleteFilter({
        salesInstanceId: source._id,
        orderStatus: "Draft",
      }),
    )
      .select("_id billingStatus")
      .session(session)
      .lean<{ _id: Types.ObjectId; billingStatus?: string }[]>();
    const batches = await Batch.find(
      withSoftDeleteFilter({ salesInstanceId: source._id }),
    )
      .select("_id")
      .session(session)
      .lean<{ _id: Types.ObjectId }[]>();
    const batchIds = batches.map((batch) => batch._id);
    const orders =
      batchIds.length > 0
        ? await Order.find(
            withSoftDeleteFilter({
              salesInstanceId: source._id,
              batchId: { $in: batchIds },
            }),
          )
            .select("_id batchId billingStatus")
            .session(session)
            .lean<
              { _id: Types.ObjectId; batchId?: Types.ObjectId; billingStatus?: string }[]
            >()
        : [];
    // A batch's Paid lines never move, and a batch never splits, so a batch
    // holding any Paid line stays with the source tab; a batch with no live
    // orders is history and stays too.
    const paidBatchIds = new Set(
      orders
        .filter((order) => order.billingStatus === "Paid" && order.batchId)
        .map((order) => String(order.batchId)),
    );
    const batchIdsWithOrders = new Set(
      orders
        .filter((order) => order.batchId)
        .map((order) => String(order.batchId)),
    );
    movedBatchIds = batchIds.filter(
      (batchId) =>
        batchIdsWithOrders.has(String(batchId)) &&
        !paidBatchIds.has(String(batchId)),
    );
    const movedBatchIdSet = new Set(movedBatchIds.map(String));
    movedOrderIds = [
      // Paid lines never move, in any mode.
      ...drafts
        .filter((order) => order.billingStatus !== "Paid")
        .map((order) => order._id),
      ...orders
        .filter((order) => order.batchId && movedBatchIdSet.has(String(order.batchId)))
        .map((order) => order._id),
    ];
  }

  if (movedOrderIds.length > 0) {
    await Order.updateMany(
      withSoftDeleteFilter({
        _id: { $in: movedOrderIds },
        salesInstanceId: source._id,
      }),
      { $set: { salesInstanceId: destination._id } },
      { session },
    );
  }
  if (movedBatchIds.length > 0) {
    await Batch.updateMany(
      withSoftDeleteFilter({
        _id: { $in: movedBatchIds },
        salesInstanceId: source._id,
      }),
      { $set: { salesInstanceId: destination._id } },
      { session },
    );
  }

  const balances = await readBillBalances(
    [source._id, destination._id],
    session,
  );

  return {
    ok: true,
    businessId: destination.businessId,
    sourceSalesInstanceId: source._id,
    destinationSalesInstanceId: destination._id,
    sourceSalesPointId: source.salesPointId,
    sourceResponsibleByUserId: source.responsibleByUserId,
    movedOrderCount: movedOrderIds.length,
    movedBatchCount: movedBatchIds.length,
    sourceBalance: balances.get(String(source._id))!,
    destinationBalance: balances.get(String(destination._id))!,
  };
}
