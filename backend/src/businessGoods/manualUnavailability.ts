/**
 * Mark and clear Manually unavailable (86), plus work-day auto-clear on read.
 *
 * Mark stamps the venue's business-local calendar date. Remaking keeps that
 * stamp. Clearing returns Available. Sold out refuses both. A later work-day
 * read clears only when a stamp was stored; legacy Manually unavailable with
 * no stamp stays sticky.
 */
import type { AvailabilityState } from "restaurant-pos-packages/enums";
import { isSupportedTimezone } from "restaurant-pos-packages/schemas/primitives";

import { conflict, notFound } from "../errors/appError.ts";
import BusinessGood from "../models/businessGood.ts";
import { resolveLocalDate } from "../utils/timezoneResolver.ts";
import { BUSINESS_GOOD_NOT_FOUND, deriveAvailability, type StoredBusinessGood } from "./readBusinessGood.ts";

/** Venue timezone resolution matching the business profile read. */
export function resolveVenueTimezone(stored: unknown): string {
  return isSupportedTimezone(stored) ? stored : "UTC";
}

export function businessLocalWorkDay(
  now: Date,
  storedTimezone: unknown,
): string {
  return resolveLocalDate(now, resolveVenueTimezone(storedTimezone));
}

export type ManualUnavailabilityWrite = {
  $set?: Record<string, unknown>;
  $unset?: Record<string, "">;
};

/**
 * Compute the mark write. Throws conflict when the good is Sold out.
 * Already-Manually-unavailable keeps the existing work day.
 */
export function markManualUnavailable(
  doc: StoredBusinessGood,
  workDay: string,
): ManualUnavailabilityWrite {
  const availability = deriveAvailability(doc);
  if (availability === "Sold out") {
    throw conflict("Sold out goods cannot be marked Manually unavailable.");
  }
  if (availability === "Manually unavailable") {
    return {};
  }
  return {
    $set: {
      availability: "Manually unavailable" satisfies AvailabilityState,
      available: false,
      manualUnavailableWorkDay: workDay,
    },
  };
}

const CLEAR_TO_AVAILABLE_WRITE: ManualUnavailabilityWrite = {
  $set: {
    availability: "Available" satisfies AvailabilityState,
    available: true,
  },
  $unset: {
    manualUnavailableWorkDay: "",
  },
};

/**
 * Compute the clear write. Throws conflict when the good is Sold out.
 * Already-Available is a no-op.
 */
export function clearManualUnavailable(
  doc: StoredBusinessGood,
): ManualUnavailabilityWrite {
  const availability = deriveAvailability(doc);
  if (availability === "Sold out") {
    throw conflict("Sold out goods cannot be cleared from Manually unavailable.");
  }
  if (availability === "Available") {
    return {};
  }
  return CLEAR_TO_AVAILABLE_WRITE;
}

/**
 * Persist a computed mark/clear write for a business good.
 * Returns the doc unchanged when the write is a no-op.
 */
export async function applyManualUnavailabilityWrite(
  doc: StoredBusinessGood,
  write: ManualUnavailabilityWrite,
): Promise<StoredBusinessGood> {
  if (!write.$set && !write.$unset) {
    return doc;
  }
  const update: Record<string, unknown> = {};
  if (write.$set) update.$set = write.$set;
  if (write.$unset) update.$unset = write.$unset;
  const updated = await BusinessGood.findOneAndUpdate(
    { _id: doc._id, businessId: doc.businessId },
    update,
    { returnDocument: "after" },
  ).lean<StoredBusinessGood | null>();
  if (!updated) {
    throw notFound(BUSINESS_GOOD_NOT_FOUND);
  }
  return updated;
}

/**
 * When Manually unavailable carries a work-day stamp older than today in the
 * venue zone, clear to Available. No stamp (including legacy) stays sticky.
 */
export function autoClearManualUnavailableIfStale(
  doc: StoredBusinessGood,
  todayWorkDay: string,
): ManualUnavailabilityWrite | null {
  const availability = deriveAvailability(doc);
  if (availability !== "Manually unavailable") {
    return null;
  }
  const stamped = doc.manualUnavailableWorkDay;
  if (typeof stamped !== "string" || stamped.length === 0) {
    return null;
  }
  if (stamped >= todayWorkDay) {
    return null;
  }
  return CLEAR_TO_AVAILABLE_WRITE;
}
