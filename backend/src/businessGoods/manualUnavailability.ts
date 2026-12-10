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

import { conflict } from "../errors/appError.ts";
import { resolveLocalDate } from "../utils/timezoneResolver.ts";
import { deriveAvailability, type StoredBusinessGood } from "./readBusinessGood.ts";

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
  return {
    $set: {
      availability: "Available" satisfies AvailabilityState,
      available: true,
    },
    $unset: {
      manualUnavailableWorkDay: "",
    },
  };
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
  return {
    $set: {
      availability: "Available" satisfies AvailabilityState,
      available: true,
    },
    $unset: {
      manualUnavailableWorkDay: "",
    },
  };
}
