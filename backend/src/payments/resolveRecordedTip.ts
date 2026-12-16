/**
 * Tip and over-tender resolution for a recorded payment. A tip is optional
 * and digital-only: a fixed amount, or a percentage of the payment amount
 * rounded to the minor unit. Cash never carries a tip line.
 *
 * Tendered defaults to amount + tip. Any surplus over that follows its
 * disposition: `change` returns it, `tip` records it as tip (digital only;
 * recorded tip is then tendered − amount), `keep` leaves it with the
 * employee off-record (cash only; nothing recorded). Surplus is measured
 * against what the payment covers, not the whole outstanding balance;
 * `recordPayment` rejects an amount that itself surpasses the outstanding
 * balance, so surplus only ever arrives through `tenderedAmount`.
 * Recorded card runs on the venue's reader, which can always charge exactly
 * amount + tip, so change is always available in stage 1.
 */
import type {
  PaymentSurplusDisposition,
  RecordablePaymentMethodType,
} from "restaurant-pos-packages/enums";
import { roundToMinorUnit } from "./billBalance.ts";

/** The client-settable tip and tender inputs of a recorded payment. */
export interface RecordedTipFields {
  tipAmount?: number;
  tipPercentage?: number;
  tenderedAmount?: number;
  surplusDisposition?: PaymentSurplusDisposition;
}

export interface RecordedTipInput extends RecordedTipFields {
  paymentMethodType: RecordablePaymentMethodType;
  /** The payment amount applied to the bill, tip excluded. */
  amount: number;
  /** Business currency for minor-unit rounding; unset reads as two-decimal. */
  currency?: string;
}

/** The tender outcome of a recorded payment, as reported to the taker. */
export interface RecordedTender {
  tenderedAmount: number;
  changeAmount: number;
  keptAmount: number;
}

export type RecordedTipResolution =
  | { ok: true; tipAmount: number; tender: RecordedTender }
  | { ok: false; detail: string };

export default function resolveRecordedTip(
  input: RecordedTipInput,
): RecordedTipResolution {
  const roundMoney = (value: number) =>
    roundToMinorUnit(value, input.currency ?? "");
  const isCash = input.paymentMethodType === "Cash";
  const disposition = input.surplusDisposition ?? "change";

  if (input.tipAmount !== undefined && input.tipPercentage !== undefined) {
    return {
      ok: false,
      detail: "Provide either a tip amount or a tip percentage, not both.",
    };
  }

  const explicitTip =
    input.tipPercentage !== undefined
      ? roundMoney((input.amount * input.tipPercentage) / 100)
      : roundMoney(input.tipAmount ?? 0);

  if (isCash && (explicitTip > 0 || disposition === "tip")) {
    return { ok: false, detail: "Cash payments never carry a tip." };
  }
  if (!isCash && disposition === "keep") {
    return {
      ok: false,
      detail: "Only a cash surplus can be kept off-record.",
    };
  }

  const totalCharged = roundMoney(input.amount + explicitTip);
  const tenderedAmount =
    input.tenderedAmount !== undefined
      ? roundMoney(input.tenderedAmount)
      : totalCharged;

  if (tenderedAmount < totalCharged) {
    return {
      ok: false,
      detail: "Tendered amount must cover the payment amount plus tip.",
    };
  }

  const surplus = roundMoney(tenderedAmount - totalCharged);
  let tipAmount = explicitTip;
  let changeAmount = surplus;
  let keptAmount = 0;
  if (surplus > 0 && disposition === "tip") {
    tipAmount = roundMoney(explicitTip + surplus);
    changeAmount = 0;
  } else if (surplus > 0 && disposition === "keep") {
    keptAmount = surplus;
    changeAmount = 0;
  }

  return {
    ok: true,
    tipAmount,
    tender: { tenderedAmount, changeAmount, keptAmount },
  };
}
