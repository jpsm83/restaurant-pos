/**
 * One part's payment form: method, tender/tip handling, and the amount.
 * Mounted fresh for each part (keyed by the arrangement in PaySection), so
 * its fields start clean for the next payer; a backend refusal keeps the
 * form open behind it. Split-mode amounts are locked to the derived part;
 * only a single payment may be edited down to a partial amount.
 */
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useErrorMessage } from "@/i18n/errorCopy";
import { createIdempotencyKey } from "@/services/idempotencyKey";
import {
  useRecordPaymentMutation,
  type RecordPaymentResult,
} from "@/services/payments/paymentsService";
import { asServiceRequestError } from "@/services/serviceErrors";
import {
  creditCardEnums,
  type PaymentSurplusDisposition,
  type RecordablePaymentMethodType,
} from "restaurant-pos-packages/enums";
import type { RecordPaymentBody } from "restaurant-pos-packages/schemas/payment";

import { toMajorUnits, toMinorUnits } from "./splitBill";

type TipKind = "none" | "percentage" | "fixed";

interface PaymentPartFormProps {
  businessId: string;
  salesInstanceId: string;
  outstandingMinor: number;
  partMinor: number | undefined;
  digits: number;
  arrangementValid: boolean;
  isResponsible: boolean;
  /** Split modes settle the derived parts as arranged; only a single
   * payment may be edited down to a partial amount. */
  lockAmount: boolean;
  onRecorded: (result: RecordPaymentResult, paidAmountMinor: number) => void;
}

/**
 * One part's payment: method, tender/tip handling, and the amount. Mounted
 * fresh for each part (keyed by the arrangement), so its fields start clean
 * for the next payer; a backend refusal keeps the form open behind it.
 */
export default function PaymentPartForm({
  businessId,
  salesInstanceId,
  outstandingMinor,
  partMinor,
  digits,
  arrangementValid,
  isResponsible,
  lockAmount,
  onRecorded,
}: PaymentPartFormProps) {
  const { t } = useTranslation("business");
  const resolveError = useErrorMessage();
  const recordMutation = useRecordPaymentMutation(businessId, salesInstanceId);
  const recordFailure = asServiceRequestError(recordMutation.error);

  const [method, setMethod] = useState<RecordablePaymentMethodType>("Cash");
  const [branch, setBranch] = useState<(typeof creditCardEnums)[number]>(
    creditCardEnums[0],
  );
  const [amountInput, setAmountInput] = useState(() =>
    partMinor !== undefined
      ? toMajorUnits(partMinor, digits).toFixed(digits)
      : "",
  );
  const [tenderedInput, setTenderedInput] = useState("");
  const [tipKind, setTipKind] = useState<TipKind>("none");
  const [tipValueInput, setTipValueInput] = useState("");
  const [disposition, setDisposition] =
    useState<PaymentSurplusDisposition>("change");
  // One key per Pay attempt: retrying the same payload (or a double-tap)
  // reuses it, while a changed payload or a new Pay after a server answer
  // starts a fresh attempt.
  const attemptRef = useRef<{
    key: string;
    payloadSignature: string;
  } | null>(null);

  const amountMajor = Number(amountInput);
  const amountMinor = Number.isFinite(amountMajor)
    ? toMinorUnits(amountMajor, digits)
    : Number.NaN;
  const amountValid =
    Number.isFinite(amountMinor) &&
    amountMinor > 0 &&
    amountMinor <= outstandingMinor;

  // One tip-kind source for validation and submission: cash never tips,
  // whatever the (card-only) tip controls last held.
  const effectiveTipKind: TipKind = method === "Card" ? tipKind : "none";
  const tipValue = Number(tipValueInput);
  const tipValid =
    effectiveTipKind === "none" ||
    (Number.isFinite(tipValue) && tipValue >= 0 && tipValueInput.trim() !== "");
  // Mirrors the server's roundMoney(amount × pct / 100) in major units, so
  // tendered validation agrees with the recorded tip at half-cent edges.
  const tipMinorApprox =
    effectiveTipKind === "percentage" && Number.isFinite(tipValue) && amountValid
      ? Math.round(
          ((toMajorUnits(amountMinor, digits) * tipValue) / 100 +
            Number.EPSILON) *
            10 ** digits,
        )
      : effectiveTipKind === "fixed" && Number.isFinite(tipValue)
        ? toMinorUnits(tipValue, digits)
        : 0;

  const tenderedMajor = Number(tenderedInput);
  const tenderedProvided = tenderedInput.trim() !== "";
  const tenderedMinor =
    tenderedProvided && Number.isFinite(tenderedMajor)
      ? toMinorUnits(tenderedMajor, digits)
      : Number.NaN;
  const tenderedValid =
    !tenderedProvided ||
    (Number.isFinite(tenderedMinor) &&
      tenderedMinor >= amountMinor + tipMinorApprox);
  const showTipHint = effectiveTipKind !== "none" && !tipValid;

  const closing = amountValid && amountMinor >= outstandingMinor;
  // A closing attempt by a non-responsible employee goes to the server,
  // whose refusal is surfaced below; the hint just sets that expectation.
  const showResponsibleHint = closing && !isResponsible;

  const submitDisabled =
    !arrangementValid ||
    !amountValid ||
    !tenderedValid ||
    !tipValid ||
    recordMutation.isPending;

  const handleMethodChange = (next: RecordablePaymentMethodType) => {
    setMethod(next);
    setDisposition("change");
    if (next === "Cash") setTipKind("none");
  };

  const submitPayment = (event: React.FormEvent) => {
    event.preventDefault();
    if (submitDisabled) return;
    const tip =
      effectiveTipKind === "percentage" && tipValue > 0
        ? { tipPercentage: tipValue }
        : effectiveTipKind === "fixed" && tipValue > 0
          ? {
              tipAmount: toMajorUnits(toMinorUnits(tipValue, digits), digits),
            }
          : {};
    const payload: Omit<RecordPaymentBody, "salesInstanceId"> = {
      paymentMethodType: method,
      methodBranch: method === "Cash" ? "Cash" : branch,
      amount: toMajorUnits(amountMinor, digits),
      ...tip,
      ...(tenderedProvided
        ? {
            tenderedAmount: toMajorUnits(tenderedMinor, digits),
            surplusDisposition: disposition,
          }
        : {}),
    };
    const payloadSignature = JSON.stringify(payload);
    if (
      !attemptRef.current ||
      attemptRef.current.payloadSignature !== payloadSignature
    ) {
      attemptRef.current = {
        key: createIdempotencyKey(),
        payloadSignature,
      };
    }
    recordMutation.mutate(
      { payment: payload, idempotencyKey: attemptRef.current.key },
      {
        onSuccess: (result) => {
          attemptRef.current = null;
          onRecorded(result, amountMinor);
        },
        onError: (error) => {
          // A completed server answer settles this attempt; a transport drop
          // or an in-flight duplicate leaves it open, so its key is kept for
          // the retry.
          const failure = asServiceRequestError(error);
          const inFlightDuplicate =
            failure?.status === 409 &&
            /already in progress/i.test(failure.serverMessage ?? "");
          if (
            failure?.status !== undefined &&
            !inFlightDuplicate
          ) {
            attemptRef.current = null;
          }
        },
      },
    );
  };

  return (
    <form className="space-y-3" onSubmit={submitPayment}>
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label htmlFor="pos-payment-method">
            {t("pos.workspace.paymentMethod")}
          </Label>
          <select
            id="pos-payment-method"
            className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            value={method}
            onChange={(event) =>
              handleMethodChange(
                event.target.value as RecordablePaymentMethodType,
              )
            }
          >
            <option value="Cash">
              {t("pos.workspace.paymentMethods.Cash")}
            </option>
            <option value="Card">
              {t("pos.workspace.paymentMethods.Card")}
            </option>
          </select>
        </div>
        {method === "Card" ? (
          <div className="space-y-1">
            <Label htmlFor="pos-card-branch">
              {t("pos.workspace.methodBranch")}
            </Label>
            <select
              id="pos-card-branch"
              className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              value={branch}
              onChange={(event) =>
                setBranch(event.target.value as (typeof creditCardEnums)[number])
              }
            >
              {creditCardEnums.map((candidate) => (
                <option key={candidate} value={candidate}>
                  {candidate}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <div className="space-y-1">
          <Label htmlFor="pos-payment-amount">
            {t("pos.workspace.amount")}
          </Label>
          <Input
            id="pos-payment-amount"
            type="number"
            step="any"
            inputMode="decimal"
            readOnly={lockAmount}
            aria-describedby={
              !amountValid && amountInput.trim() !== ""
                ? "pos-payment-amount-hint"
                : undefined
            }
            value={amountInput}
            onChange={(event) => setAmountInput(event.target.value)}
          />
        </div>
        {method === "Card" ? (
          <>
            <div className="space-y-1">
              <Label htmlFor="pos-tip-kind">{t("pos.workspace.tipKind")}</Label>
              <select
                id="pos-tip-kind"
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                value={tipKind}
                onChange={(event) => setTipKind(event.target.value as TipKind)}
              >
                <option value="none">{t("pos.workspace.tipNone")}</option>
                <option value="percentage">
                  {t("pos.workspace.tipPercentage")}
                </option>
                <option value="fixed">{t("pos.workspace.tipFixed")}</option>
              </select>
            </div>
            {tipKind !== "none" ? (
              <div className="space-y-1">
                <Label htmlFor="pos-tip-value">
                  {tipKind === "percentage"
                    ? t("pos.workspace.tipPercentageValue")
                    : t("pos.workspace.tipAmountValue")}
                </Label>
                <Input
                  id="pos-tip-value"
                  type="number"
                  step="any"
                  inputMode="decimal"
                  aria-describedby={showTipHint ? "pos-tip-hint" : undefined}
                  value={tipValueInput}
                  onChange={(event) => setTipValueInput(event.target.value)}
                />
              </div>
            ) : null}
          </>
        ) : null}
        <div className="space-y-1">
          <Label htmlFor="pos-tendered-amount">
            {t("pos.workspace.tenderedAmount")}
          </Label>
          <Input
            id="pos-tendered-amount"
            type="number"
            step="any"
            inputMode="decimal"
            aria-describedby={
              tenderedProvided && !tenderedValid
                ? "pos-tendered-hint"
                : undefined
            }
            value={tenderedInput}
            onChange={(event) => setTenderedInput(event.target.value)}
          />
        </div>
        {tenderedProvided ? (
          <div className="space-y-1">
            <Label htmlFor="pos-surplus-disposition">
              {t("pos.workspace.surplusDisposition")}
            </Label>
            <select
              id="pos-surplus-disposition"
              className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              value={disposition}
              onChange={(event) =>
                setDisposition(event.target.value as PaymentSurplusDisposition)
              }
            >
              <option value="change">{t("pos.workspace.surplusChange")}</option>
              {method === "Cash" ? (
                <option value="keep">{t("pos.workspace.surplusKeep")}</option>
              ) : (
                <option value="tip">{t("pos.workspace.surplusTip")}</option>
              )}
            </select>
          </div>
        ) : null}
      </div>

      {!amountValid && amountInput.trim() !== "" ? (
        <p id="pos-payment-amount-hint" className="text-sm text-muted-foreground">
          {t("pos.workspace.invalidPaymentAmount")}
        </p>
      ) : null}
      {showTipHint ? (
        <p id="pos-tip-hint" className="text-sm text-muted-foreground">
          {t("pos.workspace.invalidTip")}
        </p>
      ) : null}
      {tenderedProvided && !tenderedValid ? (
        <p id="pos-tendered-hint" className="text-sm text-muted-foreground">
          {t("pos.workspace.tenderedTooSmall")}
        </p>
      ) : null}
      {showResponsibleHint ? (
        <p className="text-sm text-muted-foreground">
          {t("pos.workspace.responsibleOnlyClose")}
        </p>
      ) : null}
      {recordFailure ? (
        <Alert tone="error">{resolveError(recordFailure)}</Alert>
      ) : null}

      <Button type="submit" disabled={submitDisabled}>
        {t("pos.workspace.recordPayment")}
      </Button>
    </form>
  );
}
