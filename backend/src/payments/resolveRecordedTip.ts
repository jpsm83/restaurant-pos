/**
 * Tip and over-tender resolution for a recorded payment. A tip is optional
 * and digital-only: a fixed amount, or a percentage of the payment amount
 * rounded to the currency minor unit. Cash never carries a tip line.
 *
 * The tendered amount is what the guest handed over or was charged; when it
 * is omitted it is exactly the amount plus the tip. The surplus is measured
 * against amount + tip — what that payment covers. (An amount surpassing
 * the outstanding balance with no tendered amount is the surpass-to-close
 * case, not over-tender.) The surplus follows its disposition:
 * - `change` (default): returned to the guest.
 * - `tip`: recorded as tip on the payment, attributed to the employee who
 *   took it — digital payments only, and the recorded tip is then exactly
 *   tendered − amount.
 * - `keep`: left with the employee as an off-record cash tip — cash only;
 *   nothing is recorded, and cash expected at cash-out is unaffected.
 *
 * Recorded card payments are taken on the venue's own reader, which can
 * always charge exactly amount + tip, so change is always available in
 * stage 1; methods that cannot return change arrive with provider-captured
 * methods later.
 */
import type {
  PaymentSurplusDisposition,
  RecordablePaymentMethodType,
} from "restaurant-pos-packages/enums";
import { roundMoney } from "./billBalance.ts";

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
}

export type RecordedTipResolution =
  | {
      ok: true;
      tipAmount: number;
      tenderedAmount: number;
      changeAmount: number;
      keptAmount: number;
    }
  | { ok: false; detail: string };

export default function resolveRecordedTip(
  input: RecordedTipInput,
): RecordedTipResolution {
  const isCash = input.paymentMethodType === "Cash";
  const disposition = input.surplusDisposition ?? "change";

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
  if (surplus > 0 && disposition === "tip") {
    return {
      ok: true,
      tipAmount: roundMoney(explicitTip + surplus),
      tenderedAmount,
      changeAmount: 0,
      keptAmount: 0,
    };
  }
  if (surplus > 0 && disposition === "keep") {
    return {
      ok: true,
      tipAmount: explicitTip,
      tenderedAmount,
      changeAmount: 0,
      keptAmount: surplus,
    };
  }

  return {
    ok: true,
    tipAmount: explicitTip,
    tenderedAmount,
    changeAmount: surplus,
    keptAmount: 0,
  };
}
