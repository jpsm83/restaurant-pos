/**
 * Refresh weekly and monthly roll-ups after a daily report change, and the
 * shared work-day refresh + roll-up sequence used by the report routes.
 */
import type { Types } from "mongoose";

import aggregateDailyReportsIntoWeekly from "../weeklyBusinessReport/aggregateDailyReportsIntoWeekly.ts";
import aggregateDailyReportsIntoMonthly from "../monthlyBusinessReport/aggregateDailyReportsIntoMonthly.ts";
import Business from "../models/business.ts";
import { refreshDailySalesReport } from "./refreshDailySalesReport.ts";

export type RollupTriggerSource =
  | "calculateBusinessReport"
  | "closeDailyReport";

export interface RollupRefreshResult {
  allSucceeded: boolean;
  failed: string[];
}

export interface RollupLogger {
  info(context: Record<string, unknown>, message: string): void;
  error(context: Record<string, unknown>, message: string): void;
}

export async function refreshWeeklyAndMonthlyReports(params: {
  businessId: Types.ObjectId;
  weeklyDateReference: Date;
  weeklyReportStartDay: number;
  triggerSource: RollupTriggerSource;
  log: RollupLogger;
}): Promise<RollupRefreshResult> {
  const settled = await Promise.allSettled([
    aggregateDailyReportsIntoWeekly(
      params.businessId,
      params.weeklyDateReference,
      params.weeklyReportStartDay,
    ),
    aggregateDailyReportsIntoMonthly(params.businessId),
  ]);

  const failed: string[] = [];
  if (settled[0].status === "rejected") {
    failed.push("weekly");
    params.log.error(
      {
        triggerSource: params.triggerSource,
        businessId: String(params.businessId),
        error: settled[0].reason,
      },
      "weekly report refresh failed",
    );
  } else {
    params.log.info(
      {
        triggerSource: params.triggerSource,
        businessId: String(params.businessId),
      },
      "weekly report refresh succeeded",
    );
  }

  if (settled[1].status === "rejected") {
    failed.push("monthly");
    params.log.error(
      {
        triggerSource: params.triggerSource,
        businessId: String(params.businessId),
        error: settled[1].reason,
      },
      "monthly report refresh failed",
    );
  } else {
    params.log.info(
      {
        triggerSource: params.triggerSource,
        businessId: String(params.businessId),
      },
      "monthly report refresh succeeded",
    );
  }

  return { allSucceeded: failed.length === 0, failed };
}

/** Refresh a business's roll-ups using its configured week-start day. */
export async function refreshBusinessReportRollups(params: {
  businessId: Types.ObjectId;
  triggerSource: RollupTriggerSource;
  log: RollupLogger;
}): Promise<RollupRefreshResult> {
  const businessDoc = await Business.findById(params.businessId)
    .select("reportingConfig.weeklyReportStartDay")
    .lean<{ reportingConfig?: { weeklyReportStartDay?: number } } | null>();
  return refreshWeeklyAndMonthlyReports({
    businessId: params.businessId,
    weeklyDateReference: new Date(),
    weeklyReportStartDay:
      businessDoc?.reportingConfig?.weeklyReportStartDay ?? 1,
    triggerSource: params.triggerSource,
    log: params.log,
  });
}

/** Refresh a work-day report's derived projection, then its roll-ups. */
export async function refreshWorkDayReportAndRollups(params: {
  businessId: Types.ObjectId;
  workDay: string;
  dailyReferenceNumber?: number;
  triggerSource: RollupTriggerSource;
  log: RollupLogger;
}): Promise<RollupRefreshResult> {
  await refreshDailySalesReport({
    businessId: params.businessId,
    workDay: params.workDay,
    dailyReferenceNumber: params.dailyReferenceNumber,
  });
  return refreshBusinessReportRollups({
    businessId: params.businessId,
    triggerSource: params.triggerSource,
    log: params.log,
  });
}
