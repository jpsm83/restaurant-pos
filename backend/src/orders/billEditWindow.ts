/**
 * Whether a work day's bill may still change.
 *
 * A day that was never reported is unopened. An open day that has never been
 * closed accepts the change with no edited flag. A closed day refuses until
 * it is reopened. A reopened day accepts the change and the bill and the
 * daily report both carry a durable edited flag.
 */

import { type ClientSession, Types } from "mongoose";

import DailySalesReport from "../models/dailySalesReport.ts";
import SalesInstance from "../models/salesInstance.ts";

export type BillEditWindow = "unopened" | "open" | "closed" | "reopened";

export async function resolveBillEditWindow(params: {
  businessId: Types.ObjectId;
  dailyReferenceNumber: number;
  session?: ClientSession;
}): Promise<BillEditWindow> {
  let query = DailySalesReport.findOne({
    businessId: params.businessId,
    dailyReferenceNumber: params.dailyReferenceNumber,
  }).select("isDailyReportOpen previouslyClosed");
  if (params.session) query = query.session(params.session);
  const report = (await query.lean()) as {
    isDailyReportOpen?: boolean;
    previouslyClosed?: boolean;
  } | null;

  if (!report) return "unopened";
  if (report.isDailyReportOpen === false) return "closed";
  if (report.previouslyClosed === true) return "reopened";
  return "open";
}

/** Mark the bill and its daily report edited. Both writes share the caller's transaction. */
export async function markBillEdited(params: {
  businessId: Types.ObjectId;
  salesInstanceId: Types.ObjectId;
  dailyReferenceNumber: number;
  session: ClientSession;
}): Promise<boolean> {
  const bill = await SalesInstance.updateOne(
    { _id: params.salesInstanceId },
    { $set: { edited: true } },
    { session: params.session },
  );
  const report = await DailySalesReport.updateOne(
    {
      businessId: params.businessId,
      dailyReferenceNumber: params.dailyReferenceNumber,
    },
    { $set: { edited: true } },
    { session: params.session },
  );
  return bill.matchedCount === 1 && report.matchedCount === 1;
}
