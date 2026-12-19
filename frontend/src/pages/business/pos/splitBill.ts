/**
 * POS split arrangement derivation, in integer minor units.
 *
 * A split is ephemeral UI state: nothing is persisted, and the unpaid
 * arrangement re-derives from the current outstanding balance on every
 * read, so a bill that changes before a part is paid (a late send, a void,
 * a discount) is re-split from what is actually owed now. Parts already
 * paid are plain payment history; the caller tracks only how many parts of
 * the current arrangement have been paid (`paidPartCount`).
 *
 * Modes: `single` pays the whole outstanding balance; `equal` divides it
 * into shares (first parts equal at the minor unit, the last absorbing the
 * remainder) over the shares not yet paid; `amount` keeps the staff-entered
 * parts still unpaid and auto-fills the last part with the remainder;
 * `lines` forms one part from the selected sent chargeable lines and the
 * final part from the rest — offered only before the bill's first payment,
 * because payments are never allocated to lines. Line nets arrive as
 * major-unit amounts and the selected sum is rounded to minor units once,
 * mirroring the server's bill total (which rounds the summed nets once,
 * not each line), so fractional-cent nets cannot strand the arrangement.
 */

export type SplitMode = "single" | "equal" | "amount" | "lines";

/** One sent bill line a by-lines arrangement can select. */
export interface SplitLine {
  id: string;
  /** The line's net price in major units, as stored (may be fractional). */
  amountMajor: number;
  /** Chargeable lines only: Void/Invitation lines never form a part. */
  chargeable: boolean;
}

export interface DeriveSplitInput {
  mode: SplitMode;
  /** What is owed right now, in minor units. */
  outstandingMinor: number;
  /** Currency minor-unit digits, for rounding selected line sums once. */
  digits: number;
  /** Total equal shares in the arrangement, including parts already paid. */
  shareCount: number;
  /** Staff-entered by-amount parts, in minor units. */
  enteredMinor: number[];
  lines: SplitLine[];
  selectedLineIds: readonly string[];
  /** Parts of this arrangement already settled through the payment form. */
  paidPartCount: number;
  hasRecordedPayments: boolean;
}

export interface DerivedSplit {
  partsMinor: number[];
  valid: boolean;
}

/** Split a minor-unit total into near-equal parts; the last absorbs pennies. */
function equalSplitMinor(totalMinor: number, parts: number): number[] {
  if (parts <= 1 || totalMinor <= 0) return totalMinor > 0 ? [totalMinor] : [];
  const base = Math.floor(totalMinor / parts);
  if (base <= 0) return [totalMinor];
  return [
    ...Array.from({ length: parts - 1 }, () => base),
    totalMinor - base * (parts - 1),
  ];
}

export function deriveSplitParts(input: DeriveSplitInput): DerivedSplit {
  const { outstandingMinor } = input;
  if (outstandingMinor <= 0) return { partsMinor: [], valid: true };

  switch (input.mode) {
    case "equal": {
      const remainingShares = Math.max(
        1,
        Math.trunc(input.shareCount) - input.paidPartCount,
      );
      // A share below one minor unit cannot be paid, so more remaining
      // shares than minor units owed is an invalid arrangement rather
      // than a silently collapsed single part.
      if (remainingShares > outstandingMinor) {
        return { partsMinor: [], valid: false };
      }
      return {
        partsMinor: equalSplitMinor(outstandingMinor, remainingShares),
        valid: true,
      };
    }
    case "amount": {
      const remainingEntered = input.enteredMinor.slice(input.paidPartCount);
      const enteredSum = remainingEntered.reduce((sum, part) => sum + part, 0);
      const valid =
        remainingEntered.every((part) => part > 0 && part < outstandingMinor) &&
        enteredSum < outstandingMinor;
      if (!valid) return { partsMinor: [], valid: false };
      return {
        partsMinor: [...remainingEntered, outstandingMinor - enteredSum],
        valid: true,
      };
    }
    case "lines": {
      if (input.hasRecordedPayments) {
        return { partsMinor: [outstandingMinor], valid: true };
      }
      const selected = new Set(input.selectedLineIds);
      const selectedMajor = input.lines
        .filter((candidate) => candidate.chargeable && selected.has(candidate.id))
        .reduce((sum, candidate) => sum + candidate.amountMajor, 0);
      const selectedSum = toMinorUnits(selectedMajor, input.digits);
      if (selectedSum <= 0) {
        return { partsMinor: [outstandingMinor], valid: true };
      }
      if (selectedSum > outstandingMinor) {
        return { partsMinor: [], valid: false };
      }
      return selectedSum === outstandingMinor
        ? { partsMinor: [outstandingMinor], valid: true }
        : {
            partsMinor: [selectedSum, outstandingMinor - selectedSum],
            valid: true,
          };
    }
    case "single":
    default:
      return { partsMinor: [outstandingMinor], valid: true };
  }
}

/** Convert a major-unit amount to integer minor units for `digits` places. */
export function toMinorUnits(major: number, digits: number): number {
  return Math.round(major * 10 ** digits);
}

/** Convert integer minor units back to a major-unit number for display. */
export function toMajorUnits(minor: number, digits: number): number {
  return minor / 10 ** digits;
}
