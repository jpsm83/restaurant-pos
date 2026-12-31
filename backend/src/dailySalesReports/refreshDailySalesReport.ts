/**
 * Recompute and persist one work day's derived projection inside the caller's
 * transaction. Closed reports are immutable: refresh returns without writing.
 */
import { Types, type ClientSession } from "mongoose";

import DailySalesReport from "../models/dailySalesReport.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import buildDailySalesReport from "./buildDailySalesReport.ts";

export interface RefreshDailySalesReportInput {
  businessId: Types.ObjectId;
  workDay?: string;
  dailyReferenceNumber?: number;
  session?: ClientSession | null;
}

export interface RefreshDailySalesReportResult {
  refreshed: boolean;
  reason?: "not_found" | "closed";
  reportId?: Types.ObjectId;
}

const withSession = <T extends { session(session: ClientSession): T }>(
  query: T,
  session?: ClientSession,
): T => (session ? query.session(session) : query);

interface ReportIdentity {
  _id: Types.ObjectId;
  businessId: Types.ObjectId;
  workDay?: string;
  dailyReferenceNumber?: number;
  isDailyReportOpen?: boolean;
}

export async function refreshDailySalesReport(
  input: RefreshDailySalesReportInput,
): Promise<RefreshDailySalesReportResult> {
  const session = input.session ?? undefined;
  const filter: Record<string, unknown> = {
    businessId: input.businessId,
  };
  if (input.workDay) filter.workDay = input.workDay;
  if (input.dailyReferenceNumber !== undefined) {
    filter.dailyReferenceNumber = input.dailyReferenceNumber;
  }
  if (!input.workDay && input.dailyReferenceNumber === undefined) {
    return { refreshed: false, reason: "not_found" };
  }

  const report = await withSession(
    DailySalesReport.findOne(withSoftDeleteFilter(filter))
      .select("_id businessId workDay dailyReferenceNumber isDailyReportOpen")
      .lean<ReportIdentity | null>(),
    session,
  );

  if (!report) return { refreshed: false, reason: "not_found" };
  if (report.isDailyReportOpen === false) {
    return { refreshed: false, reason: "closed", reportId: report._id };
  }

  const projection = await buildDailySalesReport({
    businessId: report.businessId,
    workDay: report.workDay,
    dailyReferenceNumber: report.dailyReferenceNumber,
    session,
  });

  const set: Record<string, unknown> = {};
  const unset: Record<string, ""> = {};
  for (const [key, value] of Object.entries(projection)) {
    if (value === undefined) {
      unset[key] = "";
    } else {
      set[key] = value;
    }
  }

  await DailySalesReport.updateOne(
    withSoftDeleteFilter({ _id: report._id }),
    { $set: set, ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}) },
    session ? { session } : undefined,
  );

  return { refreshed: true, reportId: report._id };
}

interface OrderReportIdentity {
  businessId?: Types.ObjectId;
  dailyReferenceNumber?: number;
}

/** Refresh each distinct business/day touched by a batch of orders. */
export async function refreshDailySalesReportsForOrders(
  orders: readonly OrderReportIdentity[],
  session?: ClientSession | null,
): Promise<RefreshDailySalesReportResult[]> {
  const seen = new Set<string>();
  const results: RefreshDailySalesReportResult[] = [];
  for (const order of orders) {
    if (
      !order.businessId ||
      order.dailyReferenceNumber === undefined
    ) {
      continue;
    }
    const key = `${String(order.businessId)}:${order.dailyReferenceNumber}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(
      await refreshDailySalesReport({
        businessId: order.businessId,
        dailyReferenceNumber: order.dailyReferenceNumber,
        session,
      }),
    );
  }
  return results;
}

export default refreshDailySalesReport;
