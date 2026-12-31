/**
 * Business-local work-day anchors for sales instances and daily reports.
 *
 * The anchor is server-owned: a plain `YYYY-MM-DD` date in the venue's
 * timezone (UTC fallback for a missing or invalid zone) plus the stable
 * numeric daily reference reused for that business + work day. Resolving an
 * anchor only reads; it never creates a daily report.
 */
import type { ClientSession, Types } from "mongoose";

import Business from "../models/business.ts";
import DailySalesReport from "../models/dailySalesReport.ts";
import SalesInstance from "../models/salesInstance.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import {
  resolveLocalDate,
  resolveVenueTimezone,
} from "../utils/timezoneResolver.ts";

export interface WorkDayAnchor {
  workDay: string;
  dailyReferenceNumber: number;
  timeZone: string;
}

/** The venue's business-local calendar work day for an instant. */
export function businessLocalWorkDay(
  now: Date,
  storedTimezone: unknown,
): string {
  return resolveLocalDate(now, resolveVenueTimezone(storedTimezone));
}

/** Deterministic fallback reference for a calendar work day (YYYYMMDD). */
export function workDayReferenceNumber(workDay: string): number {
  return Number(workDay.replaceAll("-", ""));
}

async function findExistingReference(params: {
  businessId: Types.ObjectId;
  workDay: string;
  session?: ClientSession;
}): Promise<number | undefined> {
  const { businessId, workDay, session } = params;

  let reportQuery = DailySalesReport.findOne(
    withSoftDeleteFilter({ businessId, workDay }),
  ).select("dailyReferenceNumber");
  if (session) reportQuery = reportQuery.session(session);
  const report = (await reportQuery.lean()) as {
    dailyReferenceNumber?: number;
  } | null;
  if (typeof report?.dailyReferenceNumber === "number") {
    return report.dailyReferenceNumber;
  }

  let instanceQuery = SalesInstance.findOne(
    withSoftDeleteFilter({ businessId, workDay }),
  ).select("dailyReferenceNumber");
  if (session) instanceQuery = instanceQuery.session(session);
  const instance = (await instanceQuery.lean()) as {
    dailyReferenceNumber?: number;
  } | null;
  return typeof instance?.dailyReferenceNumber === "number"
    ? instance.dailyReferenceNumber
    : undefined;
}

async function highestReferenceNumber(params: {
  businessId: Types.ObjectId;
  session?: ClientSession;
}): Promise<number> {
  const { businessId, session } = params;

  let reportQuery = DailySalesReport.findOne({ businessId })
    .sort({ dailyReferenceNumber: -1 })
    .select("dailyReferenceNumber")
    .setOptions({ includeDeleted: true });
  if (session) reportQuery = reportQuery.session(session);
  const report = (await reportQuery.lean()) as {
    dailyReferenceNumber?: number;
  } | null;

  let instanceQuery = SalesInstance.findOne({ businessId })
    .sort({ dailyReferenceNumber: -1 })
    .select("dailyReferenceNumber")
    .setOptions({ includeDeleted: true });
  if (session) instanceQuery = instanceQuery.session(session);
  const instance = (await instanceQuery.lean()) as {
    dailyReferenceNumber?: number;
  } | null;

  return Math.max(
    report?.dailyReferenceNumber ?? 0,
    instance?.dailyReferenceNumber ?? 0,
  );
}

/**
 * Resolve a venue's business-local work day and its stable numeric daily
 * reference inside the caller's transaction, without creating a daily report.
 */
export async function resolveWorkDayAnchor(params: {
  businessId: Types.ObjectId;
  session?: ClientSession;
  now?: Date;
}): Promise<WorkDayAnchor> {
  const { businessId, session } = params;
  const now = params.now ?? new Date();

  let businessQuery = Business.findById(businessId).select("timezone");
  if (session) businessQuery = businessQuery.session(session);
  const business = (await businessQuery.lean()) as {
    timezone?: string;
  } | null;
  const timeZone = resolveVenueTimezone(business?.timezone);
  const workDay = resolveLocalDate(now, timeZone);

  const existing = await findExistingReference({ businessId, workDay, session });
  if (existing !== undefined) {
    return { workDay, dailyReferenceNumber: existing, timeZone };
  }

  const candidate = workDayReferenceNumber(workDay);
  const highest = await highestReferenceNumber({ businessId, session });
  const dailyReferenceNumber = Math.max(highest + 1, candidate);

  return { workDay, dailyReferenceNumber, timeZone };
}
