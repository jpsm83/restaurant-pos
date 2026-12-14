import { ClientSession, Types } from "mongoose";
import type { IOrder } from "restaurant-pos-packages/interfaces/IOrder";
import type { IGoodsReduced } from "restaurant-pos-packages/interfaces/IDailySalesReport";
import {
  OPERATIONAL_REASON_ACTS,
  resolveOperationalReason,
  type OperationalReasonAct,
} from "restaurant-pos-packages/operationalReasons";
import { billingReasonWrite } from "./billingReasonWrite.ts";
import Order from "../models/order.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import SalesInstance from "../models/salesInstance.ts";
import SalesPoint from "../models/salesPoint.ts";
import applyOrderFinalizationToActorReport from "../dailySalesReports/applyOrderFinalizationToActorReport.ts";
import resolveFinalizationActorReportTarget from "../dailySalesReports/resolveFinalizationActorReportTarget.ts";
import { isIncrementalEngineEnabledForBusiness } from "../dailySalesReports/rolloutControls.ts";
import {
  recordActorUpdateFailure,
  recordActorUpdateSuccess,
  recordIdempotencySkip,
} from "../dailySalesReports/rolloutTelemetry.ts";

type SupportedFinalStatus = "Void" | "Invitation";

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
          $set: { billingStatus: finalStatus, ...reasonWrite.set },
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

    const salesInstance = (await SalesInstance.findById(salesInstanceId)
      .select("salesPointId")
      .session(session)
      .lean()) as { salesPointId?: Types.ObjectId } | null;
    if (!salesInstance?.salesPointId) {
      return { ok: false, reason: "sales_instance_missing" };
    }

    const salesPoint = (await SalesPoint.findById(salesInstance.salesPointId)
      .select("salesPointType")
      .session(session)
      .lean()) as { salesPointType?: string } | null;
    const salesPointType = salesPoint?.salesPointType;

    for (const order of orders) {
      if (
        !isIncrementalEngineEnabledForBusiness(order.businessId as Types.ObjectId)
      ) {
        recordIdempotencySkip(1, {
          reason: "incremental_engine_disabled_for_business",
          businessId: String(order.businessId),
          finalStatus,
        });
        continue;
      }

      const goods: IGoodsReduced[] = [];
      if (order.businessGoodId) {
        goods.push({
          businessGoodId: order.businessGoodId,
          quantity: 1,
          totalPrice: order.orderGrossPrice,
          totalCostPrice: order.orderCostPrice,
        });
      }
      (order.addOns ?? []).forEach((addOnId) => {
        goods.push({ businessGoodId: addOnId, quantity: 1 });
      });

      const { targetBucket, employeeOnDuty } =
        await resolveFinalizationActorReportTarget({
          userId: order.createdByUserId as Types.ObjectId,
          businessId: order.businessId as Types.ObjectId,
          salesPointType,
          session,
        });

      const applyResult = await applyOrderFinalizationToActorReport({
        businessId: order.businessId as Types.ObjectId,
        dailyReferenceNumber: order.dailyReferenceNumber as number,
        order: {
          billingStatus: finalStatus,
          orderGrossPrice: order.orderGrossPrice,
          orderNetPrice: order.orderNetPrice,
          orderTips: order.orderTips,
          orderCostPrice: order.orderCostPrice,
          paymentMethod: order.paymentMethod,
          goods,
          reasonCode: resolution.code,
          previouslySettled: order.billingStatus === "Paid",
        },
        targetBucket,
        attribution: {
          userId: order.createdByUserId as Types.ObjectId,
          employeeOnDuty,
          salesPointType,
          salesPointId:
            targetBucket === "selfOrderingSalesReport"
              ? salesInstance.salesPointId
              : undefined,
        },
        session,
      });

      if (!applyResult.applied) {
        recordActorUpdateFailure({
          reason: applyResult.reason ?? "unknown_reason",
          orderId: String(order._id),
          businessId: String(order.businessId),
          finalStatus,
        });
        return {
          ok: false,
          reason: "report_failed",
          detail: applyResult.reason ?? "unknown reason",
        };
      }

      recordActorUpdateSuccess({
        orderId: String(order._id),
        businessId: String(order.businessId),
        finalStatus,
      });
    }

    return { ok: true };
  } catch (error) {
    return { ok: false, reason: "failed", detail: String(error) };
  }
};

export default finalizeOrdersBillingStatus;
