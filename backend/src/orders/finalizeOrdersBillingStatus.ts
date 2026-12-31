import { ClientSession, Types } from "mongoose";
import type { IOrder } from "restaurant-pos-packages/interfaces/IOrder";
import {
  OPERATIONAL_REASON_ACTS,
  resolveOperationalReason,
  type OperationalReasonAct,
} from "restaurant-pos-packages/operationalReasons";
import type { UnchargedBillingStatus } from "restaurant-pos-packages/enums";
import { billingReasonWrite } from "./billingReasonWrite.ts";
import Order from "../models/order.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { refreshDailySalesReport } from "../dailySalesReports/refreshDailySalesReport.ts";
import {
  recordActorUpdateFailure,
  recordIdempotencySkip,
} from "../dailySalesReports/rolloutTelemetry.ts";

type SupportedFinalStatus = UnchargedBillingStatus;

const FINAL_STATUS_TO_ACT: Record<SupportedFinalStatus, OperationalReasonAct> = {
  Void: OPERATIONAL_REASON_ACTS.VOID,
  Invitation: OPERATIONAL_REASON_ACTS.INVITATION,
};

/** The raw void/invitation reason selection resolved and enforced during finalization. */
export interface BillingReasonSelection {
  code: string;
  note?: string;
}

export type FinalizeOrdersResult =
  | { ok: true }
  | {
      ok: false;
      reason: "reason_rejected" | "not_chargeable" | "update_failed" | "sales_instance_missing" | "report_failed" | "failed";
      detail?: string;
    };

const CHARGEABLE_BILLING = ["Open", "Paid"] as const;

const finalizeOrdersBillingStatus = async (
  ordersIdsArr: Types.ObjectId[],
  salesInstanceId: Types.ObjectId,
  finalStatus: SupportedFinalStatus,
  reason: BillingReasonSelection,
  session: ClientSession,
): Promise<FinalizeOrdersResult> => {
  const resolution = resolveOperationalReason(
    FINAL_STATUS_TO_ACT[finalStatus],
    reason.code,
    reason.note,
  );
  if (!resolution.success) {
    return { ok: false, reason: "reason_rejected", detail: resolution.error };
  }

  try {
    const orders = (await Order.find({
      _id: { $in: ordersIdsArr },
      billingStatus: { $in: CHARGEABLE_BILLING },
      salesInstanceId,
    })
      .select(
        "_id salesInstanceId billingStatus orderNetPrice orderGrossPrice orderCostPrice orderTips paymentMethod dailyReferenceNumber businessId createdByUserId businessGoodId addOns",
      )
      .session(session)
      .lean()) as unknown as Pick<
      IOrder,
      | "_id"
      | "salesInstanceId"
      | "billingStatus"
      | "orderNetPrice"
      | "orderGrossPrice"
      | "orderCostPrice"
      | "orderTips"
      | "paymentMethod"
      | "dailyReferenceNumber"
      | "businessId"
      | "createdByUserId"
      | "businessGoodId"
      | "addOns"
    >[] | null;

    if (!orders || orders.length !== ordersIdsArr.length) {
      return { ok: false, reason: "not_chargeable" };
    }

    const reasonWrite = billingReasonWrite(resolution);
    const bulkUpdateOrders = orders.map((order) => ({
      updateOne: {
        filter: withSoftDeleteFilter({
          _id: order._id,
          billingStatus: order.billingStatus,
        }),
        update: {
          // A void or invitation line is untaxed, even one settled earlier.
          $set: {
            billingStatus: finalStatus,
            orderTaxAmount: 0,
            orderTaxBreakdown: [],
            orderTipTaxAmount: 0,
            ...reasonWrite.set,
          },
          ...(Object.keys(reasonWrite.unset).length > 0
            ? { $unset: reasonWrite.unset }
            : {}),
        },
      },
    }));
    const bulkUpdateResult = await Order.bulkWrite(bulkUpdateOrders, { session });

    if (bulkUpdateResult.modifiedCount !== orders.length) {
      const skipped = orders.length - bulkUpdateResult.modifiedCount;
      if (skipped > 0) {
        recordIdempotencySkip(skipped, {
          salesInstanceId: String(salesInstanceId),
          finalStatus,
        });
      }
      return { ok: false, reason: "update_failed" };
    }

    const firstOrder = orders[0];
    if (!firstOrder) return { ok: true };
    const refreshed = await refreshDailySalesReport({
      businessId: firstOrder.businessId as Types.ObjectId,
      dailyReferenceNumber: firstOrder.dailyReferenceNumber as number,
      session,
    });
    if (!refreshed.refreshed && refreshed.reason === "not_found") {
      recordActorUpdateFailure({
        reason: "Daily report not found.",
        businessId: String(firstOrder.businessId),
        finalStatus,
      });
      return {
        ok: false,
        reason: "report_failed",
        detail: "Daily report not found.",
      };
    }

    return { ok: true };
  } catch (error) {
    return { ok: false, reason: "failed", detail: String(error) };
  }
};

export default finalizeOrdersBillingStatus;
