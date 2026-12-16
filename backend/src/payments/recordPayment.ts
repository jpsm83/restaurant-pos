/**
 * Record a settlement payment against a staff tab's bill inside the caller's
 * transaction. The payment is written against the bill (the sales instance),
 * never allocated across individual orders. When the bill's outstanding
 * balance is covered or surpassed, the sales instance closes in the same
 * transaction.
 */
import type { ClientSession, Types } from "mongoose";
import type { IPayment } from "restaurant-pos-packages/interfaces/IPayment";
import type { RecordablePaymentMethodType } from "restaurant-pos-packages/enums";
import getEffectiveUserRoleAtTime from "../auth/getEffectiveUserRoleAtTime.ts";
import Order from "../models/order.ts";
import Payment from "../models/payment.ts";
import Reservation from "../models/reservation.ts";
import SalesInstance from "../models/salesInstance.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { readBillBalance, type BillBalance } from "./billBalance.ts";
import resolveRecordedTip from "./resolveRecordedTip.ts";
import validateRecordedPaymentMethod from "./validateRecordedPaymentMethod.ts";

export interface RecordPaymentParams {
  salesInstanceId: Types.ObjectId;
  paymentMethodType: RecordablePaymentMethodType;
  methodBranch: string;
  /** The amount applied to the bill, tip excluded. */
  amount: number;
  tipAmount?: number;
  tipPercentage?: number;
  tenderedAmount?: number;
  surplusAsTip?: boolean;
  takenByUserId: Types.ObjectId;
  session: ClientSession;
  now?: Date;
}

export type RecordPaymentResult =
  | ({
      ok: true;
      payment: IPayment;
      salesInstanceClosed: boolean;
      tenderedAmount: number;
      changeAmount: number;
    } & BillBalance)
  | {
      ok: false;
      reason:
        | "not_found"
        | "not_on_duty"
        | "closed"
        | "cash_not_staff_tab"
        | "not_staff_tab";
    }
  | { ok: false; reason: "invalid_method"; detail: string }
  | { ok: false; reason: "invalid_tip"; detail: string };

interface StaffTabForPayment {
  _id: Types.ObjectId;
  businessId: Types.ObjectId;
  salesInstanceStatus: "Occupied" | "Reserved" | "Bill" | "Closed";
  openedAsRole?: "employee" | "customer";
  responsibleByUserId?: Types.ObjectId;
  reservationId?: Types.ObjectId;
}

export default async function recordPayment(
  params: RecordPaymentParams,
): Promise<RecordPaymentResult> {
  const { session, salesInstanceId, takenByUserId } = params;
  const now = params.now ?? new Date();

  // Lock the sales instance for the transaction by touching its updatedAt:
  // concurrent payments serialize so the last commit sees every earlier
  // payment and can close a covered bill. A WriteConflict retries.
  const instance = await SalesInstance.findOneAndUpdate(
    withSoftDeleteFilter({ _id: salesInstanceId }),
    { $set: { updatedAt: now } },
    { session, returnDocument: "after" },
  )
    .select(
      "businessId salesInstanceStatus openedAsRole responsibleByUserId reservationId",
    )
    .lean<StaffTabForPayment | null>();

  if (!instance) return { ok: false, reason: "not_found" };

  const onDuty =
    (await getEffectiveUserRoleAtTime({
      userId: takenByUserId,
      businessId: instance.businessId,
      session,
    })) === "employee";
  if (!onDuty) return { ok: false, reason: "not_on_duty" };

  if (instance.salesInstanceStatus === "Closed") {
    return { ok: false, reason: "closed" };
  }
  if (instance.openedAsRole !== "employee") {
    return {
      ok: false,
      reason:
        params.paymentMethodType === "Cash"
          ? "cash_not_staff_tab"
          : "not_staff_tab",
    };
  }

  const methodCheck = validateRecordedPaymentMethod(
    params.paymentMethodType,
    params.methodBranch,
  );
  if (methodCheck !== true) {
    return { ok: false, reason: "invalid_method", detail: methodCheck };
  }

  const tip = resolveRecordedTip({
    paymentMethodType: params.paymentMethodType,
    amount: params.amount,
    tipAmount: params.tipAmount,
    tipPercentage: params.tipPercentage,
    tenderedAmount: params.tenderedAmount,
    surplusAsTip: params.surplusAsTip,
  });
  if (!tip.ok) {
    return { ok: false, reason: "invalid_tip", detail: tip.detail };
  }

  const [paymentDoc] = await Payment.create(
    [
      {
        businessId: instance.businessId,
        salesInstanceId: instance._id,
        paymentMethodType: params.paymentMethodType,
        methodBranch: params.methodBranch,
        amount: params.amount,
        tipAmount: tip.tipAmount,
        takenByUserId,
        takenByCapacity: "employee",
        takenAt: now,
        status: "settled",
      },
    ],
    { session },
  );

  const balance = await readBillBalance(instance._id, session);
  const covered = balance.totalSettled >= balance.totalNetOwed;

  if (covered) {
    const closed = await SalesInstance.updateOne(
      withSoftDeleteFilter({
        _id: instance._id,
        salesInstanceStatus: { $ne: "Closed" },
      }),
      {
        $set: {
          salesInstanceStatus: "Closed",
          closedAt: now,
          closedByUserId: instance.responsibleByUserId ?? takenByUserId,
        },
      },
      { session },
    );

    if (closed.modifiedCount !== 1) {
      throw new Error("Failed to close sales instance!");
    }

    // Every chargeable committed line is settled with the bill. Payment is
    // recorded against the bill, so no per-order payment allocation is written.
    await Order.updateMany(
      withSoftDeleteFilter({
        salesInstanceId: instance._id,
        batchId: { $exists: true, $ne: null },
        billingStatus: { $nin: ["Void", "Invitation", "Paid"] },
      }),
      { $set: { billingStatus: "Paid" } },
      { session },
    );

    // A reservation is Completed once every linked tab is closed.
    const reservation = await Reservation.findOne({
      $or: [
        { salesInstanceId: instance._id },
        { _id: instance.reservationId },
      ],
    })
      .select("_id status")
      .session(session)
      .lean<{ _id: Types.ObjectId; status?: string } | null>();

    if (
      reservation &&
      reservation.status !== "Cancelled" &&
      reservation.status !== "NoShow"
    ) {
      await Reservation.updateOne(
        { _id: reservation._id },
        { $set: { status: "Completed" } },
        { session },
      );
    }
  }

  return {
    ok: true,
    payment: paymentDoc.toObject() as IPayment,
    salesInstanceClosed: covered,
    tenderedAmount: tip.tenderedAmount,
    changeAmount: tip.changeAmount,
    ...balance,
  };
}
