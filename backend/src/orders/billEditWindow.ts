/**
 * Whether a work day's bill may still change.
 *
 * A day that was never reported is unopened. An open day that has never been
 * closed accepts an open line with no edited flag. A closed day refuses until
 * it is reopened. A paid line stays final until that reopen. A reopened day
 * accepts the change and the bill and the
 * daily report both carry a durable edited flag.
 */

import { type ClientSession, Types } from "mongoose";

import DailySalesReport from "../models/dailySalesReport.ts";
import SalesInstance from "../models/salesInstance.ts";
import { replaceActiveDocuments } from "../documents/replaceDocuments.ts";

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

export type BillChangeRefusal = "day_closed" | "settled";

/**
 * Whether this bill change is allowed.
 *
 * A closed day refuses every change. A paid line may be voided, invited, or
 * cancelled only after the day is reopened; a manual discount never takes a
 * paid line (the caller already refuses a non-open billing status).
 */
export function billChangeRefusal(params: {
  window: BillEditWindow;
  billingStatus?: string;
  paidRecovery: boolean;
}): BillChangeRefusal | null {
  if (params.window === "closed") return "day_closed";
  if (
    params.paidRecovery &&
    params.billingStatus === "Paid" &&
    params.window !== "reopened"
  ) {
    return "settled";
  }
  return null;
}

/**
 * On a reopened day, mark the bill and the daily report edited, then issue
 * replacement snapshots for any active issued documents. Any other window is
 * a no-op that counts as recorded and never replaces documents.
 */
export async function recordReopenedBillEdit(params: {
  window: BillEditWindow;
  businessId: Types.ObjectId;
  salesInstanceId: Types.ObjectId;
  dailyReferenceNumber: number;
  session: ClientSession;
  now?: Date;
}): Promise<boolean> {
  if (params.window !== "reopened") return true;
  const marked = await markBillEdited(params);
  if (!marked) return false;
  await replaceActiveDocuments({
    salesInstanceId: params.salesInstanceId,
    session: params.session,
    now: params.now,
  });
  return true;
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
