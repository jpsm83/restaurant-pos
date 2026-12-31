/**
 * Recompute and persist one work day's derived projection inside the caller's
 * transaction. Closed reports are immutable: refresh returns without writing.
 */
import { Types, type ClientSession } from "mongoose";

import DailySalesReport from "../models/dailySalesReport.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import buildDailySalesReport from "./buildDailySalesReport.ts";

export interface RefreshDailySalesReportInput {
  businessId?: Types.ObjectId;
  reportId?: Types.ObjectId;
  dailySalesReportId?: Types.ObjectId;
  workDay?: string;
  dailyReferenceNumber?: number;
  session?: ClientSession | null;
}

export interface RefreshDailySalesReportResult {
  refreshed: boolean;
  reason?: "not_found" | "closed";
  reportId?: Types.ObjectId;
}

export async function refreshDailySalesReport(
  input: RefreshDailySalesReportInput,
): Promise<RefreshDailySalesReportResult> {
  const session = input.session ?? undefined;
  const reportId = input.reportId ?? input.dailySalesReportId;
  const filter: Record<string, unknown> = {};
  if (reportId) {
    filter._id = reportId;
  } else if (
    input.businessId &&
    input.dailyReferenceNumber !== undefined
  ) {
    filter.businessId = input.businessId;
    filter.dailyReferenceNumber = input.dailyReferenceNumber;
  } else if (input.businessId && input.workDay) {
    filter.businessId = input.businessId;
    filter.workDay = input.workDay;
  } else if (input.workDay) {
    filter.workDay = input.workDay;
  }
  if (
    !reportId &&
    !input.workDay &&
    input.dailyReferenceNumber === undefined
  ) {
    return { refreshed: false, reason: "not_found" };
  }

  let reportQuery = DailySalesReport.findOne(withSoftDeleteFilter(filter)).select(
    "_id businessId workDay dailyReferenceNumber isDailyReportOpen employeesDailySalesReport",
  );
  if (session) reportQuery = reportQuery.session(session);
  const report = (await reportQuery.lean()) as
    | {
        _id: Types.ObjectId;
        businessId: Types.ObjectId;
        workDay?: string;
        dailyReferenceNumber?: number;
        isDailyReportOpen?: boolean;
        employeesDailySalesReport?: Array<{ userId?: Types.ObjectId }>;
      }
    | null;

  if (!report) return { refreshed: false, reason: "not_found" };
  if (report.isDailyReportOpen === false) {
    return { refreshed: false, reason: "closed", reportId: report._id };
  }

  const projection = await buildDailySalesReport({
    businessId: report.businessId,
    reportId: report._id,
    workDay: report.workDay,
    dailyReferenceNumber: report.dailyReferenceNumber,
    session,
  });

  // Keep the zeroed bucket for an employee whose only activity was just
  // removed (e.g. a cancelled line), matching the incremental report shape.
  const existingEmployeeIds = new Set(
    (report.employeesDailySalesReport ?? []).map((row) => String(row.userId)),
  );
  const returnedEmployeeIds = new Set(
    projection.employeesDailySalesReport.map((row) => String(row.userId)),
  );
  for (const existingId of existingEmployeeIds) {
    if (returnedEmployeeIds.has(existingId)) continue;
    const existingRow = (report.employeesDailySalesReport ?? []).find(
      (row) => String(row.userId) === existingId,
    );
    if (!existingRow?.userId) continue;
    projection.employeesDailySalesReport.push({
      userId: existingRow.userId,
      hasOpenSalesInstances: false,
      totalSalesBeforeAdjustments: 0,
      totalNetPaidAmount: 0,
      totalTipsReceived: 0,
      totalCostOfGoodsSold: 0,
      totalCustomersServed: 0,
      averageCustomerExpenditure: 0,
      totalVoidValue: 0,
      totalInvitedValue: 0,
      totalTaxAmount: 0,
      totalRecordedTax: 0,
      totalTipTaxAmount: 0,
      totalManualDiscountValue: 0,
    });
  }

  const set: Record<string, unknown> = {};
  const unset: Record<string, ""> = {};
  const optionalKeys = new Set([
    "deliveryDailySalesReport",
    "selfOrderingSalesReport",
    "businessPaymentMethods",
    "dailySoldGoods",
    "dailyVoidedGoods",
    "dailyInvitedGoods",
    "dailyTaxByCategory",
    "dailyRecordedTaxByCategory",
    "dailyTaxBreakdown",
    "dailyManualDiscountValueByReason",
    "dailyManualDiscountByReason",
  ]);

  for (const [key, value] of Object.entries(projection)) {
    if (value === undefined) {
      if (optionalKeys.has(key)) unset[key] = "";
      continue;
    }
    set[key] = value;
  }

  const update: Record<string, unknown> = { $set: set };
  if (Object.keys(unset).length > 0) update.$unset = unset;

  await DailySalesReport.updateOne(
    withSoftDeleteFilter({ _id: report._id }),
    update,
    session ? { session } : undefined,
  );

  return { refreshed: true, reportId: report._id };
}

export default refreshDailySalesReport;
