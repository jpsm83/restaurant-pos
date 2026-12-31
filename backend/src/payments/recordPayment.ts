/**
 * Record a settlement payment against a staff tab's bill inside the caller's
 * transaction. The payment is written against the bill (the sales instance),
 * never allocated across individual orders. When the bill's outstanding
 * balance is covered or surpassed, the sales instance closes in the same
 * transaction — and only the tab's responsible employee may take that
 * closing payment; any on-duty employee may still pay in part.
 */
import type { ClientSession, Types } from "mongoose";
import type { IPayment } from "restaurant-pos-packages/interfaces/IPayment";
import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";
import type { RecordablePaymentMethodType } from "restaurant-pos-packages/enums";
import Order from "../models/order.ts";
import Payment from "../models/payment.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import {
  isOnDutyEmployee,
  isResponsibleEmployee,
  lockStaffTab,
} from "../salesInstances/lockStaffTab.ts";
import {
  readBillBalance,
  roundToMinorUnit,
  type BillBalance,
} from "./billBalance.ts";
import { closeCoveredBill } from "./closeCoveredBill.ts";
import { refreshDailySalesReport } from "../dailySalesReports/refreshDailySalesReport.ts";
import resolveRecordedTip, {
  type RecordedTender,
  type RecordedTipFields,
} from "./resolveRecordedTip.ts";
import validateRecordedPaymentMethod from "./validateRecordedPaymentMethod.ts";
import {
  extractedTax,
  loadSettlementTaxContext,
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
      /** Present only when this payment closed the tab (the issued receipt). */
      receipt?: ICustomerReceipt;
    } & BillBalance)
  | {
      ok: false;
      reason:
        | "not_found"
        | "not_on_duty"
        | "closed"
        | "cash_not_staff_tab"
        | "not_staff_tab"
        | "not_responsible"
        | "drafts_present";
    }
  | { ok: false; reason: "invalid_method"; detail: string }
  | { ok: false; reason: "invalid_tip"; detail: string }
  | { ok: false; reason: "invalid_amount"; detail: string };

export default async function recordPayment(
  params: RecordPaymentParams,
): Promise<RecordPaymentResult> {
  const { session, salesInstanceId, takenByUserId } = params;
  const now = params.now ?? new Date();

  // Locking the instance serializes concurrent payments so the last
  // commit sees every earlier payment and can close a covered bill.
  const instance = await lockStaffTab({ salesInstanceId, session, now });

  if (!instance) return { ok: false, reason: "not_found" };

  const onDuty = await isOnDutyEmployee({
    userId: takenByUserId,
    businessId: instance.businessId,
    now,
    session,
  });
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

  // One normalization for the whole act: the amount applied to the bill
  // is the currency-minor-unit rounding of what the client sent, and that
  // same value drives tip resolution, the outstanding guard, the cover
  // check, and the stored Payment — so the ledger never records an
  // unrounded amount the balance would round differently.
  const appliedAmount = roundToMinorUnit(
    params.amount,
    taxContext.currency,
  );
  if (appliedAmount <= 0) {
    return {
      ok: false,
      reason: "invalid_amount",
      detail: "Payment amount must be at least one minor unit of the business currency.",
    };
  }

  const tip = resolveRecordedTip({
    paymentMethodType: params.paymentMethodType,
    amount: appliedAmount,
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
  if (appliedAmount > balanceBefore.outstandingBalance) {
    return {
      ok: false,
      reason: "invalid_amount",
      detail:
        "Payment amount cannot exceed the outstanding balance; record any surplus through the tendered amount and surplus disposition.",
    };
  }

  // Responsible-only close: a payment that covers the outstanding balance
  // closes the tab, so only the tab's responsible employee may take it —
  // admin/owner actors get no exemption, responsibility moves by handover.
  // Non-closing partial payments stay open to any on-duty employee. Cover
  // is the applied amount reaching the outstanding balance (the guard
  // above already refuses anything beyond it), judged after the same
  // normalization the stored payment uses.
  const closing = appliedAmount >= balanceBefore.outstandingBalance;
  if (closing && !isResponsibleEmployee(instance, takenByUserId)) {
    return { ok: false, reason: "not_responsible" };
  }
  // A closing payment strands any drafts on the tab (a closed tab accepts
  // no sends), so — as with the zero-owed close — drafts must be sent or
  // removed first. Part-payments are unaffected.
  if (closing) {
    const draftCount = await Order.countDocuments(
      withSoftDeleteFilter({
        salesInstanceId: instance._id,
        orderStatus: "Draft",
      }),
    ).session(session);
    if (draftCount > 0) return { ok: false, reason: "drafts_present" };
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
        amount: appliedAmount,
        tipAmount: tip.tipAmount,
        tipTaxAmount,
        tenderedAmount: tip.tender.tenderedAmount,
        changeAmount: tip.tender.changeAmount,
        keptAmount: tip.tender.keptAmount,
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

  let receipt: ICustomerReceipt | undefined;
  if (covered) {
    const issued = await closeCoveredBill({
      instance,
      closedByUserId: takenByUserId,
      now,
      session,
      taxContext,
    });
    receipt = issued.receipt;
  } else {
    // An open bill's recorded payment still counts immediately on its work day.
    await refreshDailySalesReport({
      businessId: instance.businessId,
      workDay: instance.workDay,
      dailyReferenceNumber: instance.dailyReferenceNumber,
      session,
    });
  }

  return {
    ok: true,
    payment: paymentDoc.toObject() as IPayment,
    salesInstanceClosed: covered,
    tender: tip.tender,
    ...(receipt ? { receipt } : {}),
    ...balance,
  };
}
