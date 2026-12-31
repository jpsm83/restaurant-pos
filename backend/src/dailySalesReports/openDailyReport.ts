/**
 * Idempotently open the one daily sales report for a business-local work day.
 *
 * Called inside the first order-send or self-service pay-to-commit
 * transaction; opening an empty sales instance never reaches this seam. A
 * unique active (businessId, workDay) index backs the concurrency guarantee.
 */
import type { ClientSession } from "mongoose";
import type { IDailySalesReport } from "restaurant-pos-packages/interfaces/IDailySalesReport";

import DailySalesReport from "../models/dailySalesReport.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { isDuplicateKeyError } from "../mongo/duplicateKey.ts";
import { RetryableTransactionConflictError } from "../mongo/transientClusterError.ts";
import {
  resolveWorkDayAnchor,
  type WorkDayAnchor,
  type WorkDayScope,
} from "./workDay.ts";

export interface OpenDailyReportParams extends WorkDayScope {
  dailyReferenceNumber: number;
  session: ClientSession;
}

async function findOpenReport(
  params: WorkDayScope & { session: ClientSession },
): Promise<IDailySalesReport | null> {
  return DailySalesReport.findOne(
    withSoftDeleteFilter({
      businessId: params.businessId,
      workDay: params.workDay,
    }),
  )
    .session(params.session)
    .lean<IDailySalesReport | null>();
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

    throw new RetryableTransactionConflictError(
      `Daily report for work day ${params.workDay} was opened concurrently`,
    );
  }
}

/** Resolve the venue's work-day anchor and open/reuse its report in one step. */
export async function openDailyReportForBusiness(params: {
  businessId: WorkDayScope["businessId"];
  session: ClientSession;
  now?: Date;
}): Promise<WorkDayAnchor> {
  const anchor = await resolveWorkDayAnchor({
    businessId: params.businessId,
    session: params.session,
    now: params.now,
  });
  await openDailyReport({
    businessId: params.businessId,
    workDay: anchor.workDay,
    dailyReferenceNumber: anchor.dailyReferenceNumber,
    session: params.session,
  });
  return anchor;
}

export default openDailyReport;
