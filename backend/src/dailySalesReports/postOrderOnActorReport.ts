/**
 * Where one order lands on the daily report, and the write that posts it.
 *
 * Close, void, and invitation all resolve the actor bucket the same way and
 * then hand the line to the incremental report. Cancel does not use this
 * write: it removes a line that was already posted.
 */

import { type ClientSession, Types } from "mongoose";

import SalesPoint from "../models/salesPoint.ts";
import applyOrderFinalizationToActorReport, {
  type FinalizationOrderPayload,
  type ReportTargetBucket,
} from "./applyOrderFinalizationToActorReport.ts";
import resolveFinalizationActorReportTarget from "./resolveFinalizationActorReportTarget.ts";

export async function readSalesPointType(
  salesPointId: Types.ObjectId | undefined,
  session?: ClientSession,
): Promise<string | undefined> {
  if (!salesPointId) return undefined;
  let query = SalesPoint.findById(salesPointId).select("salesPointType").lean();
  if (session) query = query.session(session);
  const salesPoint = (await query) as { salesPointType?: string } | null;
  return salesPoint?.salesPointType;
}

export async function actorReportPlacement(params: {
  userId: Types.ObjectId;
  businessId: Types.ObjectId;
  salesPointType?: string;
  salesPointId?: Types.ObjectId;
  session?: ClientSession;
}): Promise<{
  targetBucket: ReportTargetBucket;
  employeeOnDuty: boolean;
  salesPointId?: Types.ObjectId;
}> {
  const { targetBucket, employeeOnDuty } =
    await resolveFinalizationActorReportTarget({
      userId: params.userId,
      businessId: params.businessId,
      salesPointType: params.salesPointType,
      session: params.session,
    });
  return {
    targetBucket,
    employeeOnDuty,
    salesPointId:
      targetBucket === "selfOrderingSalesReport" ? params.salesPointId : undefined,
  };
}

export async function postOrderOnActorReport(params: {
  businessId: Types.ObjectId;
  dailyReferenceNumber: number;
  userId: Types.ObjectId;
  salesPointType?: string;
  salesPointId?: Types.ObjectId;
  session?: ClientSession;
  order: FinalizationOrderPayload;
}): Promise<{ applied: boolean; reason?: string }> {
  const placement = await actorReportPlacement(params);
  return applyOrderFinalizationToActorReport({
    businessId: params.businessId,
    dailyReferenceNumber: params.dailyReferenceNumber,
    order: params.order,
    targetBucket: placement.targetBucket,
    attribution: {
      userId: params.userId,
      employeeOnDuty: placement.employeeOnDuty,
      salesPointType: params.salesPointType,
      salesPointId: placement.salesPointId,
    },
    session: params.session,
  });
}
