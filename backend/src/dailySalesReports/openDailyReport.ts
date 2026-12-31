/**
 * Idempotently open the one daily sales report for a business-local work day.
 *
 * Called inside the first order-send or self-service pay-to-commit
 * transaction; opening an empty sales instance never reaches this seam. A
 * unique active (businessId, workDay) index backs the concurrency guarantee.
 */
import type { ClientSession, Types } from "mongoose";
import type { IDailySalesReport } from "restaurant-pos-packages/interfaces/IDailySalesReport";

import DailySalesReport from "../models/dailySalesReport.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { isDuplicateKeyError } from "../mongo/duplicateKey.ts";

export interface OpenDailyReportParams {
  businessId: Types.ObjectId;
  workDay: string;
  dailyReferenceNumber: number;
  session: ClientSession;
}

async function findOpenReport(params: {
  businessId: Types.ObjectId;
  workDay: string;
  session: ClientSession;
}): Promise<IDailySalesReport | null> {
  return DailySalesReport.findOne(
    withSoftDeleteFilter({
      businessId: params.businessId,
      workDay: params.workDay,
    }),
  )
    .session(params.session)
    .lean() as unknown as Promise<IDailySalesReport | null>;
}

export async function openDailyReport(
  params: OpenDailyReportParams,
): Promise<IDailySalesReport> {
  const existing = await findOpenReport(params);
  if (existing) return existing;

  try {
    const [created] = await DailySalesReport.create(
      [
        {
          businessId: params.businessId,
          workDay: params.workDay,
          dailyReferenceNumber: params.dailyReferenceNumber,
          isDailyReportOpen: true,
        },
      ],
      { session: params.session },
    );
    if (!created) throw new Error("Failed to open the daily sales report");
    return created.toObject() as unknown as IDailySalesReport;
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;

    // A concurrent attempt may have committed the same work-day report. If
    // this transaction can still see it, return it; otherwise surface a
    // retryable conflict so the caller's transaction retries and sees it.
    const existingAfterRace = await findOpenReport(params).catch(() => null);
    if (existingAfterRace) return existingAfterRace;

    throw new Error(
      `WriteConflict opening daily report for work day ${params.workDay}`,
    );
  }
}

export default openDailyReport;
