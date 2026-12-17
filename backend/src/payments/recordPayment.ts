/**
 * Record a settlement payment against a staff tab's bill inside the caller's
 * transaction. The payment is written against the bill (the sales instance),
 * never allocated across individual orders. When the bill's outstanding
 * balance is covered or surpassed, the sales instance closes in the same
 * transaction.
 */
import type { ClientSession, Types } from "mongoose";
import type { IPayment } from "restaurant-pos-packages/interfaces/IPayment";
import {
  unchargedBillingStatusEnums,
  type RecordablePaymentMethodType,
} from "restaurant-pos-packages/enums";
import getEffectiveUserRoleAtTime from "../auth/getEffectiveUserRoleAtTime.ts";
import Order from "../models/order.ts";
import Payment from "../models/payment.ts";
import Reservation from "../models/reservation.ts";
import SalesInstance from "../models/salesInstance.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import {
  readBillBalance,
  roundToMinorUnit,
  type BillBalance,
} from "./billBalance.ts";
import resolveRecordedTip, {
  type RecordedTender,
  type RecordedTipFields,
} from "./resolveRecordedTip.ts";
import validateRecordedPaymentMethod from "./validateRecordedPaymentMethod.ts";
import {
  extractedTax,
  loadSettlementTaxContext,
  orderTaxesForSettlement,
  type OrderLineForTax,
} from "./settlementTax.ts";

export interface RecordPaymentParams {
  salesInstanceId: Types.ObjectId;
  paymentMethodType: RecordablePaymentMethodType;
  methodBranch: string;
  /** The amount applied to the bill, tip excluded. */
  amount: number;
  /** Tip and tender inputs, resolved by `resolveRecordedTip`. */
  tip?: RecordedTipFields;
  takenByUserId: Types.ObjectId;
  session: ClientSession;
  now?: Date;
}

export type RecordPaymentResult =
  | ({
      ok: true;
      payment: IPayment;
      salesInstanceClosed: boolean;
      tender: RecordedTender;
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
  | { ok: false; reason: "invalid_tip"; detail: string }
  | { ok: false; reason: "invalid_amount"; detail: string };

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
      now,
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

  // Settlement tax reads the configuration as it stands now: the tip's tax
  // is stamped on the payment, and a covered bill stamps its lines below.
  // Loaded before tip resolution so percentage tips round to the currency's
  // minor unit.
  const taxContext = await loadSettlementTaxContext(
    instance.businessId,
    session,
  );

  const tip = resolveRecordedTip({
    paymentMethodType: params.paymentMethodType,
    amount: params.amount,
    currency: taxContext.currency,
    ...params.tip,
  });
  if (!tip.ok) {
    return { ok: false, reason: "invalid_tip", detail: tip.detail };
  }

  // The amount applied to the bill never surpasses what is owed: a
  // tendered surplus is routed through tenderedAmount and its
  // disposition (change, recorded tip, or off-record keep), so no
  // surplus is ever recorded as unexplained settled amount.
  const balanceBefore = await readBillBalance(instance._id, session);
  if (
    roundToMinorUnit(params.amount, taxContext.currency) >
    balanceBefore.outstandingBalance
  ) {
    return {
      ok: false,
      reason: "invalid_amount",
      detail:
        "Payment amount cannot exceed the outstanding balance; record any surplus through the tendered amount and surplus disposition.",
    };
  }

  const tipTaxAmount = extractedTax(
    tip.tipAmount,
    taxContext.taxConfig.Tip,
    taxContext.currency,
  );

  const [paymentDoc] = await Payment.create(
    [
      {
        businessId: instance.businessId,
        salesInstanceId: instance._id,
        paymentMethodType: params.paymentMethodType,
        methodBranch: params.methodBranch,
        amount: params.amount,
        tipAmount: tip.tipAmount,
        tipTaxAmount,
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

    // Every chargeable committed line is settled with the bill, recording
    // the tax drawn out of its final price at the rates reading now.
    // Payment is recorded against the bill, so no per-order payment
    // allocation is written.
    const notChargeable = [...unchargedBillingStatusEnums, "Paid"];
    const chargeableLines = await Order.find(
      withSoftDeleteFilter({
        salesInstanceId: instance._id,
        batchId: { $exists: true, $ne: null },
        billingStatus: { $nin: notChargeable },
      }),
    )
      .select("_id businessGoodId orderNetPrice billingStatus components")
      .session(session)
      .lean<OrderLineForTax[]>();

    if (chargeableLines.length > 0) {
      const taxByOrderId = await orderTaxesForSettlement(
        chargeableLines,
        taxContext,
        session,
      );
      const settledLines = await Order.bulkWrite(
        chargeableLines.map((line) => ({
          updateOne: {
            filter: withSoftDeleteFilter({
              _id: line._id,
              billingStatus: { $nin: notChargeable },
            }),
            update: {
              $set: {
                billingStatus: "Paid",
                orderTaxAmount: taxByOrderId.get(String(line._id)) ?? 0,
              },
            },
          },
        })),
        { session },
      );
      if (settledLines.modifiedCount !== chargeableLines.length) {
        throw new Error("Failed to settle all orders!");
      }
    }

    // Void and invitation lines stay on the bill uncharged and untaxed.
    await Order.updateMany(
      withSoftDeleteFilter({
        salesInstanceId: instance._id,
        batchId: { $exists: true, $ne: null },
        billingStatus: { $in: [...unchargedBillingStatusEnums] },
      }),
      { $set: { orderTaxAmount: 0, orderTipTaxAmount: 0 } },
      { session },
    );

    // The tab's linked reservation is Completed once the tab settles.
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
    tender: tip.tender,
    ...balance,
  };
}
