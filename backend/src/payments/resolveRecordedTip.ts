/**
 * Tip and over-tender resolution for a recorded payment. A tip is optional
 * and digital-only: a fixed amount, or a percentage of the payment amount
 * rounded to the currency minor unit. Cash never carries a tip line.
 *
 * The tendered amount is what the guest handed over or was charged; when it
 * is omitted it is exactly the amount plus the tip. Any surplus over that
 * total comes back as change — on a digital payment the guest may instead
 * have the whole surplus recorded as tip (`surplusAsTip`), attributed to the
 * employee who took the payment. On cash the surplus is always change (or
 * kept off-record); it is never a recorded tip.
 */
import type { RecordablePaymentMethodType } from "restaurant-pos-packages/enums";
import { roundMoney } from "./billBalance.ts";

export interface RecordedTipInput {
  paymentMethodType: RecordablePaymentMethodType;
  /** The payment amount applied to the bill, tip excluded. */
  amount: number;
  tipAmount?: number;
  tipPercentage?: number;
  tenderedAmount?: number;
  surplusAsTip?: boolean;
}

export type RecordedTipResolution =
  | { ok: true; tipAmount: number; tenderedAmount: number; changeAmount: number }
  | { ok: false; detail: string };

export default function resolveRecordedTip(
  input: RecordedTipInput,
): RecordedTipResolution {
  const isCash = input.paymentMethodType === "Cash";

  const explicitTip =
    input.tipPercentage !== undefined
      ? roundMoney((input.amount * input.tipPercentage) / 100)
      : roundMoney(input.tipAmount ?? 0);

  if (isCash && (explicitTip > 0 || input.surplusAsTip === true)) {
    return { ok: false, detail: "Cash payments never carry a tip." };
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
  if (surplus > 0 && input.surplusAsTip === true) {
    return {
      ok: true,
      tipAmount: roundMoney(explicitTip + surplus),
      tenderedAmount,
      changeAmount: 0,
    };
  }

  return { ok: true, tipAmount: explicitTip, tenderedAmount, changeAmount: surplus };
}
