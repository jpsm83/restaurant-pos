/**
 * POS split arrangement derivation — pure minor-unit part computation.
 * Amounts are integer minor units; the unpaid arrangement re-derives from
 * the current outstanding balance on every read.
 */
import { describe, expect, it } from "vitest";

import {
  deriveSplitParts,
  type DeriveSplitInput,
  type SplitLine,
} from "../pos/splitBill";

const line = (id: string, amountMajor: number, chargeable = true): SplitLine => ({
  id,
  amountMajor,
  chargeable,
});

const splitInput = (
  overrides: Partial<DeriveSplitInput>,
): DeriveSplitInput => ({
  mode: "single",
  outstandingMinor: 1000,
  digits: 2,
  shareCount: 1,
  enteredMinor: [],
  lines: [],
  selectedLineIds: [],
  paidPartCount: 0,
  hasRecordedPayments: false,
  ...overrides,
});

describe("deriveSplitParts", () => {
  it("splits equally with the last part absorbing the remainder pennies", () => {
    expect(
      deriveSplitParts(splitInput({ mode: "equal", shareCount: 3 })),
    ).toEqual({ partsMinor: [333, 333, 334], valid: true });
  });

  it("re-derives the remaining equal shares from the current outstanding balance", () => {
    // One share of the original 10.00 was paid; a new 5.00 order was sent
    // after it. The two unpaid shares re-derive from the 11.67 now owed.
    expect(
      deriveSplitParts(
        splitInput({
          mode: "equal",
          outstandingMinor: 1167,
          shareCount: 3,
          paidPartCount: 1,
          hasRecordedPayments: true,
        }),
      ).partsMinor,
    ).toEqual([583, 584]);
  });

  it("marks an equal arrangement with more remaining shares than minor units invalid", () => {
    expect(
      deriveSplitParts(
        splitInput({ mode: "equal", outstandingMinor: 2, shareCount: 5 }),
      ),
    ).toEqual({ partsMinor: [], valid: false });
    // After one share is paid only one share remains for the last unit.
    expect(
      deriveSplitParts(
        splitInput({
          mode: "equal",
          outstandingMinor: 1,
          shareCount: 5,
          paidPartCount: 4,
        }),
      ),
    ).toEqual({ partsMinor: [1], valid: true });
  });

  it("auto-fills the last by-amount part with the remainder", () => {
    expect(
      deriveSplitParts(
        splitInput({ mode: "amount", enteredMinor: [400, 250] }),
      ),
    ).toEqual({ partsMinor: [400, 250, 350], valid: true });
  });

  it("rejects by-amount parts that are not positive and below the outstanding balance", () => {
    const byAmount = (enteredMinor: number[]) =>
      splitInput({ mode: "amount", enteredMinor });
    expect(deriveSplitParts(byAmount([0])).valid).toBe(false);
    expect(deriveSplitParts(byAmount([1000])).valid).toBe(false);
    expect(deriveSplitParts(byAmount([600, 500])).valid).toBe(false);
  });

  it("consumes entered parts as they are paid and re-derives the final part", () => {
    expect(
      deriveSplitParts(
        splitInput({
          mode: "amount",
          outstandingMinor: 600,
          enteredMinor: [400, 250],
          paidPartCount: 1,
          hasRecordedPayments: true,
        }),
      ).partsMinor,
    ).toEqual([250, 350]);
  });

  it("forms a by-lines part from the selected chargeable lines and the final part from the rest", () => {
    expect(
      deriveSplitParts(
        splitInput({
          mode: "lines",
          lines: [line("a", 3), line("b", 4.5), line("c", 2.5), line("v", 9.99, false)],
          selectedLineIds: ["a", "v"],
        }),
      ),
    ).toEqual({ partsMinor: [300, 700], valid: true });
  });

  it("rounds the selected line sum once, like the server bill total", () => {
    // Two fractional-cent nets (e.g. manual-discount lines stored
    // unrounded): rounding each line first would sum to 2002 against the
    // server's 2001 outstanding and strand the arrangement invalid.
    const fractional = [line("a", 10.005), line("b", 10.005)];
    expect(
      deriveSplitParts(
        splitInput({
          mode: "lines",
          outstandingMinor: 2001,
          lines: fractional,
          selectedLineIds: ["a", "b"],
        }),
      ),
    ).toEqual({ partsMinor: [2001], valid: true });
    // One selected line: its rounded share, remainder in the final part.
    expect(
      deriveSplitParts(
        splitInput({
          mode: "lines",
          outstandingMinor: 2001,
          lines: fractional,
          selectedLineIds: ["a"],
        }),
      ).partsMinor,
    ).toEqual([1001, 1000]);
  });

  it("does not offer by-lines after the first recorded payment", () => {
    expect(
      deriveSplitParts(
        splitInput({
          mode: "lines",
          outstandingMinor: 700,
          lines: [line("a", 3), line("b", 4)],
          selectedLineIds: ["a"],
          paidPartCount: 1,
          hasRecordedPayments: true,
        }),
      ).partsMinor,
    ).toEqual([700]);
  });

  it("returns a single part for a whole-bill payment and no parts when nothing is owed", () => {
    expect(
      deriveSplitParts(splitInput({ mode: "single", outstandingMinor: 1234 }))
        .partsMinor,
    ).toEqual([1234]);
    expect(
      deriveSplitParts(splitInput({ mode: "single", outstandingMinor: 0 }))
        .partsMinor,
    ).toEqual([]);
  });
});
