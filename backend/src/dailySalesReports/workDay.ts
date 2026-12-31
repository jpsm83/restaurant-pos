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
  resolveVenueWorkDay,
} from "../utils/timezoneResolver.ts";

export interface WorkDayAnchor {
  workDay: string;
  dailyReferenceNumber: number;
  timeZone: string;
}

export const businessLocalWorkDay = resolveVenueWorkDay;

export async function resolveBusinessTimezone(
  businessId: Types.ObjectId,
): Promise<string> {
  const business = (await Business.findById(businessId)
    .select("timezone")
    .lean()) as { timezone?: string } | null;
  return resolveVenueTimezone(business?.timezone);
}

export interface ReportWorkDayShape {
  workDay?: string;
  createdAt?: unknown;
}

export function deriveReportWorkDay(
  report: ReportWorkDayShape,
  timeZone: string,
): string | undefined {
  const createdAt = report.createdAt;
  if (!createdAt) return undefined;
  const instant =
    createdAt instanceof Date ? createdAt : new Date(String(createdAt));
  if (Number.isNaN(instant.getTime())) return undefined;
  return resolveLocalDate(instant, timeZone);
}

export function attachDerivedWorkDay<T extends ReportWorkDayShape>(
  report: T,
  timeZone: string,
): T & { workDay?: string } {
  if (typeof report.workDay === "string" && report.workDay.length > 0) {
    return report;
  }
  const workDay = deriveReportWorkDay(report, timeZone);
  return workDay ? { ...report, workDay } : report;
}

export function filterReportsByWorkDay<T extends ReportWorkDayShape>(
  reports: readonly T[],
  timeZone: string,
  filter: { workDay?: string; startDate?: string; endDate?: string },
): Array<T & { workDay?: string }> {
  const enriched = reports.map((report) =>
    attachDerivedWorkDay(report, timeZone),
  );
  const hasFilter =
    filter.workDay !== undefined ||
    filter.startDate !== undefined ||
    filter.endDate !== undefined;
  if (!hasFilter) return enriched;
  return enriched.filter((report) => {
    const workDay = report.workDay;
    if (typeof workDay !== "string") return false;
    if (filter.workDay !== undefined && workDay !== filter.workDay) {
      return false;
    }
    if (filter.startDate !== undefined && workDay < filter.startDate) {
      return false;
    }
    if (filter.endDate !== undefined && workDay > filter.endDate) {
      return false;
    }
    return true;
  });
}

/** Deterministic fallback reference for a calendar work day (YYYYMMDD). */
export function workDayReferenceNumber(workDay: string): number {
  return Number(workDay.replaceAll("-", ""));
}

function attachSession<T extends { session(session: ClientSession): T }>(
  query: T,
  session?: ClientSession,
): T {
  return session ? query.session(session) : query;
}

async function findExistingReference(params: {
  businessId: Types.ObjectId;
  workDay: string;
  session?: ClientSession;
}): Promise<number | undefined> {
  const { businessId, workDay, session } = params;

  const report = (await attachSession(
    DailySalesReport.findOne(withSoftDeleteFilter({ businessId, workDay })).select(
      "dailyReferenceNumber",
    ),
    session,
  ).lean()) as { dailyReferenceNumber?: number } | null;
  if (typeof report?.dailyReferenceNumber === "number") {
    return report.dailyReferenceNumber;
  }

  const instance = (await attachSession(
    SalesInstance.findOne(withSoftDeleteFilter({ businessId, workDay })).select(
      "dailyReferenceNumber",
    ),
    session,
  ).lean()) as { dailyReferenceNumber?: number } | null;
  return typeof instance?.dailyReferenceNumber === "number"
    ? instance.dailyReferenceNumber
    : undefined;
}

async function highestReferenceNumber(params: {
  businessId: Types.ObjectId;
  session?: ClientSession;
}): Promise<number> {
  const { businessId, session } = params;

  const report = (await attachSession(
    DailySalesReport.findOne({ businessId })
      .sort({ dailyReferenceNumber: -1 })
      .select("dailyReferenceNumber")
      .setOptions({ includeDeleted: true }),
    session,
  ).lean()) as { dailyReferenceNumber?: number } | null;

  const instance = (await attachSession(
    SalesInstance.findOne({ businessId })
      .sort({ dailyReferenceNumber: -1 })
      .select("dailyReferenceNumber")
      .setOptions({ includeDeleted: true }),
    session,
  ).lean()) as { dailyReferenceNumber?: number } | null;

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

  const business = (await attachSession(
    Business.findById(businessId).select("timezone"),
    session,
  ).lean()) as {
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
