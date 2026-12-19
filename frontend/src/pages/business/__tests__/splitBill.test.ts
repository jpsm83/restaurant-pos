/**
 * POS split arrangement derivation — pure minor-unit part computation.
 * Amounts are integer minor units; the unpaid arrangement re-derives from
 * the current outstanding balance on every read.
 */
import { describe, expect, it } from "vitest";

import {
  deriveSplitParts,
  type SplitLine,
} from "../pos/splitBill";

const line = (id: string, amountMinor: number, chargeable = true): SplitLine => ({
  id,
  amountMinor,
  chargeable,
});

describe("deriveSplitParts", () => {
  it("splits equally with the last part absorbing the remainder pennies", () => {
    expect(
      deriveSplitParts({
        mode: "equal",
        outstandingMinor: 1000,
        shareCount: 3,
        enteredMinor: [],
        lines: [],
        selectedLineIds: [],
        paidPartCount: 0,
        hasRecordedPayments: false,
      }),
    ).toEqual({ partsMinor: [333, 333, 334], valid: true });
  });

  it("re-derives the remaining equal shares from the current outstanding balance", () => {
    // One share of the original 10.00 was paid; a new 5.00 order was sent
    // after it. The two unpaid shares re-derive from the 11.67 now owed.
    expect(
      deriveSplitParts({
        mode: "equal",
        outstandingMinor: 1167,
        shareCount: 3,
        enteredMinor: [],
        lines: [],
        selectedLineIds: [],
        paidPartCount: 1,
        hasRecordedPayments: true,
      }).partsMinor,
    ).toEqual([583, 584]);
  });

  it("auto-fills the last by-amount part with the remainder", () => {
    expect(
      deriveSplitParts({
        mode: "amount",
        outstandingMinor: 1000,
        shareCount: 1,
        enteredMinor: [400, 250],
        lines: [],
        selectedLineIds: [],
        paidPartCount: 0,
        hasRecordedPayments: false,
      }),
    ).toEqual({ partsMinor: [400, 250, 350], valid: true });
  });

  it("rejects by-amount parts that are not positive and below the outstanding balance", () => {
    const base = {
      mode: "amount" as const,
      outstandingMinor: 1000,
      shareCount: 1,
      lines: [],
      selectedLineIds: [] as string[],
      paidPartCount: 0,
      hasRecordedPayments: false,
    };
    expect(deriveSplitParts({ ...base, enteredMinor: [0] }).valid).toBe(false);
    expect(deriveSplitParts({ ...base, enteredMinor: [1000] }).valid).toBe(false);
    expect(deriveSplitParts({ ...base, enteredMinor: [600, 500] }).valid).toBe(false);
  });

  it("consumes entered parts as they are paid and re-derives the final part", () => {
    expect(
      deriveSplitParts({
        mode: "amount",
        outstandingMinor: 600,
        shareCount: 1,
        enteredMinor: [400, 250],
        lines: [],
        selectedLineIds: [],
        paidPartCount: 1,
        hasRecordedPayments: true,
      }).partsMinor,
    ).toEqual([250, 350]);
  });

  it("forms a by-lines part from the selected chargeable lines and the final part from the rest", () => {
    expect(
      deriveSplitParts({
        mode: "lines",
        outstandingMinor: 1000,
        shareCount: 1,
        enteredMinor: [],
        lines: [line("a", 300), line("b", 450), line("c", 250), line("v", 999, false)],
        selectedLineIds: ["a", "v"],
        paidPartCount: 0,
        hasRecordedPayments: false,
      }),
    ).toEqual({ partsMinor: [300, 700], valid: true });
  });

  it("does not offer by-lines after the first recorded payment", () => {
    expect(
      deriveSplitParts({
        mode: "lines",
        outstandingMinor: 700,
        shareCount: 1,
        enteredMinor: [],
        lines: [line("a", 300), line("b", 400)],
        selectedLineIds: ["a"],
        paidPartCount: 1,
        hasRecordedPayments: true,
      }).partsMinor,
    ).toEqual([700]);
  });

  it("returns a single part for a whole-bill payment and no parts when nothing is owed", () => {
    const base = {
      shareCount: 1,
      enteredMinor: [],
      lines: [],
      selectedLineIds: [] as string[],
      paidPartCount: 0,
      hasRecordedPayments: false,
    };
    expect(
      deriveSplitParts({ ...base, mode: "single", outstandingMinor: 1234 })
        .partsMinor,
    ).toEqual([1234]);
    expect(
      deriveSplitParts({ ...base, mode: "single", outstandingMinor: 0 }).partsMinor,
    ).toEqual([]);
  });
});
