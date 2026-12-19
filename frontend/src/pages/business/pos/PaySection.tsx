/**
 * POS pay screen: request the bill, record part-payments against the
 * outstanding balance, and close the tab.
 *
 * Any on-duty employee may request the bill (Occupied → Bill, idempotent)
 * and may pay in part. Only the tab's responsible employee performs the
 * closing act — a covering payment or the zero-owed close: a closing
 * attempt by anyone else is refused by the server and shown readably here,
 * while partial payments keep working. The split arrangement is ephemeral
 * UI state (see splitBill): own method, tip, and tender handling per part,
 * each settled through sequential calls to the existing payments route.
 * Cash never offers a tip line; card tips are a percentage or a fixed
 * amount of the part being paid.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { useAuth } from "@/auth/store/AuthContext";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useErrorMessage } from "@/i18n/errorCopy";
import {
  useRecordPaymentMutation,
  type RecordPaymentResult,
} from "@/services/payments/paymentsService";
import type { PosOrderView } from "@/services/orders/ordersService";
import {
  useCloseZeroOwedBillMutation,
  useRequestBillMutation,
  type PosTabBatchView,
} from "@/services/salesInstances/staffTabsService";
import { asServiceRequestError } from "@/services/serviceErrors";
import {
  creditCardEnums,
  currencyMinorUnitDigits,
  type PaymentSurplusDisposition,
  type RecordablePaymentMethodType,
} from "restaurant-pos-packages/enums";
import type { SalesInstanceStatus } from "restaurant-pos-packages/schemas/salesInstances";

import { isChargeableLine } from "./billLines";
import {
  deriveSplitParts,
  toMajorUnits,
  toMinorUnits,
  type SplitMode,
} from "./splitBill";

export interface PaySectionProps {
  businessId: string;
  salesInstanceId: string;
  tabStatus?: SalesInstanceStatus;
  guests?: number;
  responsibleUserId?: string;
  batches: PosTabBatchView[];
  hasRecordedPayments: boolean;
  outstandingBalance: number;
  draftsCount: number;
  currency?: string;
  money: (value: number) => string;
  lineSummary: (order: PosOrderView) => string;
}

type TipKind = "none" | "percentage" | "fixed";

export default function PaySection({
  businessId,
  salesInstanceId,
  tabStatus,
  guests,
  responsibleUserId,
  batches,
  hasRecordedPayments,
  outstandingBalance,
  draftsCount,
  currency,
  money,
  lineSummary,
}: PaySectionProps) {
  const { t } = useTranslation("business");
  const resolveError = useErrorMessage();
  const { state } = useAuth();
  const currentUserId =
    state.status === "authenticated" ? state.user?.id : undefined;
  const isResponsible =
    currentUserId !== undefined &&
    responsibleUserId !== undefined &&
    responsibleUserId !== "" &&
    currentUserId === responsibleUserId;

  const digits = currencyMinorUnitDigits(currency ?? "");
  const outstandingMinor = toMinorUnits(outstandingBalance, digits);

  const requestBillMutation = useRequestBillMutation(salesInstanceId);
  const closeZeroMutation = useCloseZeroOwedBillMutation(
    businessId,
    salesInstanceId,
  );
  const requestBillFailure = asServiceRequestError(requestBillMutation.error);
  const closeZeroFailure = asServiceRequestError(closeZeroMutation.error);

  const [mode, setMode] = useState<SplitMode>("single");
  const [shareCountInput, setShareCountInput] = useState(() =>
    String(guests !== undefined && guests >= 1 ? guests : 1),
  );
  const [enteredInputs, setEnteredInputs] = useState<string[]>([]);
  const [selectedLineIds, setSelectedLineIds] = useState<string[]>([]);
  const [paidPartCount, setPaidPartCount] = useState(0);
  const [lastResult, setLastResult] = useState<RecordPaymentResult | null>(null);

  const shareCount = Number(shareCountInput);
  // Each share must be worth at least one minor unit, so the count cannot
  // exceed what is owed in minor units (also bounds the parts list size).
  const shareCountValid =
    Number.isInteger(shareCount) &&
    shareCount >= 1 &&
    shareCount <= outstandingMinor;

  const enteredMinor = enteredInputs.map((value) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? toMinorUnits(parsed, digits) : Number.NaN;
  });

  const allSentLines = batches.flatMap((batch) => batch.orders);
  const chargeableLines = allSentLines.filter(isChargeableLine);
  const committedCount = allSentLines.length;
  // Legacy tabs settled per-order have Paid lines but no Payment documents;
  // their bill was already (partly) paid, so by-lines stays unoffered.
  const billHasPayments =
    hasRecordedPayments ||
    allSentLines.some((order) => order.billingStatus === "Paid");
  const effectiveMode: SplitMode =
    mode === "lines" && billHasPayments ? "single" : mode;

  const derived = deriveSplitParts({
    mode: effectiveMode,
    outstandingMinor,
    digits,
    shareCount: shareCountValid ? shareCount : 1,
    enteredMinor,
    lines: allSentLines.map((order) => ({
      id: order._id,
      amountMajor: order.orderNetPrice,
      chargeable: isChargeableLine(order),
    })),
    selectedLineIds,
    paidPartCount,
    hasRecordedPayments: billHasPayments,
  });
  // The share count only constrains the equal arrangement; an out-of-range
  // default (guests on a tiny bill) must not block other modes' payments.
  const arrangementValid =
    derived.valid && (effectiveMode !== "equal" || shareCountValid);

  const handleModeChange = (next: SplitMode) => {
    setMode(next);
    // A mode switch starts a fresh arrangement against the current
    // outstanding balance: parts already paid are payment history, so the
    // entered parts, line selection, and share count of the previous
    // arrangement must not resurrect them as still due.
    setPaidPartCount(0);
    setEnteredInputs([]);
    setSelectedLineIds([]);
    setShareCountInput(String(guests !== undefined && guests >= 1 ? guests : 1));
    setLastResult(null);
  };

  const handlePaymentRecorded = (
    result: RecordPaymentResult,
    paidAmountMinor: number,
  ) => {
    setLastResult(result);
    if (effectiveMode === "lines") {
      setMode("single");
      setSelectedLineIds([]);
      setPaidPartCount(0);
    } else if (
      (effectiveMode === "equal" || effectiveMode === "amount") &&
      paidAmountMinor === derived.partsMinor[0]
    ) {
      // Only a payment of the derived part advances the arrangement; any
      // other amount leaves the unpaid parts to re-derive as they stand.
      setPaidPartCount((current) => current + 1);
    }
  };

  const toggleLineSelected = (orderId: string, selected: boolean) => {
    setSelectedLineIds((current) =>
      selected
        ? [...current, orderId]
        : current.filter((candidate) => candidate !== orderId),
    );
  };

  const canZeroClose =
    outstandingMinor === 0 && committedCount > 0 && draftsCount === 0;

  return (
    <Card className="w-full max-w-4xl">
      <CardHeader>
        <CardTitle className="text-base">{t("pos.workspace.payTitle")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {tabStatus === "Occupied" ? (
          <div className="space-y-2">
            <Button
              type="button"
              variant="outline"
              disabled={requestBillMutation.isPending}
              onClick={() => requestBillMutation.mutate()}
            >
              {t("pos.workspace.requestBill")}
            </Button>
            {requestBillFailure ? (
              <Alert tone="error">{resolveError(requestBillFailure)}</Alert>
            ) : null}
          </div>
        ) : null}

        {lastResult ? (
          <Alert tone="success">
            <div>
              {lastResult.salesInstanceClosed
                ? t("pos.workspace.paymentRecordedClosed")
                : t("pos.workspace.paymentRecordedRemaining", {
                    amount: money(lastResult.outstandingBalance),
                  })}
            </div>
            {lastResult.payment?.tipAmount !== undefined &&
            lastResult.payment.tipAmount > 0 ? (
              <div>
                {t("pos.workspace.paymentTip", {
                  amount: money(lastResult.payment.tipAmount),
                })}
              </div>
            ) : null}
            {lastResult.changeAmount > 0 ? (
              <div>
                {t("pos.workspace.changeDue", {
                  amount: money(lastResult.changeAmount),
                })}
              </div>
            ) : null}
            {lastResult.keptAmount > 0 ? (
              <div>
                {t("pos.workspace.keptSurplus", {
                  amount: money(lastResult.keptAmount),
                })}
              </div>
            ) : null}
          </Alert>
        ) : null}

        {outstandingMinor === 0 ? (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">
              {t("pos.workspace.nothingOwed")}
            </p>
            {draftsCount > 0 && committedCount > 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("pos.workspace.draftsBeforeClose")}
              </p>
            ) : null}
            {canZeroClose ? (
              <Button
                type="button"
                disabled={closeZeroMutation.isPending}
                onClick={() => closeZeroMutation.mutate()}
              >
                {t("pos.workspace.closeZeroOwed")}
              </Button>
            ) : null}
            {canZeroClose && !isResponsible ? (
              <p className="text-sm text-muted-foreground">
                {t("pos.workspace.responsibleOnlyClose")}
              </p>
            ) : null}
            {closeZeroFailure ? (
              <Alert tone="error">{resolveError(closeZeroFailure)}</Alert>
            ) : null}
          </div>
        ) : (
          <>
            <div className="space-y-1">
              <Label htmlFor="pos-split-mode">
                {t("pos.workspace.splitMode")}
              </Label>
              <select
                id="pos-split-mode"
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                value={effectiveMode}
                onChange={(event) =>
                  handleModeChange(event.target.value as SplitMode)
                }
              >
                <option value="single">{t("pos.workspace.splitSingle")}</option>
                <option value="equal">{t("pos.workspace.splitEqual")}</option>
                <option value="amount">{t("pos.workspace.splitAmount")}</option>
                {billHasPayments ? null : (
                  <option value="lines">{t("pos.workspace.splitLines")}</option>
                )}
              </select>
            </div>

            {effectiveMode === "equal" ? (
              <div className="space-y-1">
                <Label htmlFor="pos-share-count">
                  {t("pos.workspace.sharesCount")}
                </Label>
                <Input
                  id="pos-share-count"
                  type="number"
                  min={1}
                  step={1}
                  inputMode="numeric"
                  value={shareCountInput}
                  onChange={(event) => setShareCountInput(event.target.value)}
                />
              </div>
            ) : null}

            {effectiveMode === "amount" ? (
              <div className="space-y-2">
                {enteredInputs.slice(paidPartCount).map((value, offset) => {
                  const index = paidPartCount + offset;
                  return (
                  <div key={index} className="flex items-center gap-2">
                    <div className="flex-1 space-y-1">
                      <Label htmlFor={`pos-part-amount-${index}`}>
                        {t("pos.workspace.partAmount", { index: index + 1 })}
                      </Label>
                      <Input
                        id={`pos-part-amount-${index}`}
                        type="number"
                        step="any"
                        inputMode="decimal"
                        value={value}
                        onChange={(event) =>
                          setEnteredInputs((current) =>
                            current.map((candidate, candidateIndex) =>
                              candidateIndex === index
                                ? event.target.value
                                : candidate,
                            ),
                          )
                        }
                      />
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      aria-label={t("pos.workspace.removePartAmount", {
                        index: index + 1,
                      })}
                      onClick={() =>
                        setEnteredInputs((current) =>
                          current.filter((_, candidateIndex) => candidateIndex !== index),
                        )
                      }
                    >
                      ×
                    </Button>
                  </div>
                  );
                })}
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setEnteredInputs((current) => [...current, ""])}
                >
                  {t("pos.workspace.addPartAmount")}
                </Button>
              </div>
            ) : null}

            {effectiveMode === "lines" ? (
              <ul className="space-y-1">
                {chargeableLines.map((order) => (
                  <li
                    key={order._id}
                    className="flex items-center gap-2 text-sm"
                  >
                    <Checkbox
                      aria-label={t("pos.workspace.selectLine", {
                        name: lineSummary(order),
                      })}
                      checked={selectedLineIds.includes(order._id)}
                      onCheckedChange={(checked) =>
                        toggleLineSelected(order._id, checked === true)
                      }
                    />
                    <span className="flex-1">{lineSummary(order)}</span>
                    <span>{money(order.orderNetPrice)}</span>
                  </li>
                ))}
              </ul>
            ) : null}

            {derived.partsMinor.length > 1 ? (
              <ul className="space-y-1 text-sm" aria-live="polite">
                {derived.partsMinor.map((partMinor, index) => (
                  <li key={index} className="flex items-center justify-between">
                    <span>
                      {t("pos.workspace.partLabel", {
                        index: paidPartCount + index + 1,
                      })}
                    </span>
                    <span>{money(toMajorUnits(partMinor, digits))}</span>
                  </li>
                ))}
              </ul>
            ) : null}

            {!arrangementValid && effectiveMode === "equal" ? (
              <Alert tone="error">
                {t("pos.workspace.invalidShareCount")}
              </Alert>
            ) : null}
            {!arrangementValid && effectiveMode === "amount" ? (
              <Alert tone="error">
                {t("pos.workspace.invalidSplitAmount")}
              </Alert>
            ) : null}
            {!arrangementValid && effectiveMode === "lines" ? (
              <Alert tone="error">
                {t("pos.workspace.invalidLineSelection")}
              </Alert>
            ) : null}

            <PaymentPartForm
              key={`${effectiveMode}-${paidPartCount}-${derived.partsMinor[0] ?? "none"}-${outstandingMinor}`}
              businessId={businessId}
              salesInstanceId={salesInstanceId}
              outstandingMinor={outstandingMinor}
              partMinor={derived.partsMinor[0]}
              digits={digits}
              arrangementValid={arrangementValid}
              isResponsible={isResponsible}
              lockAmount={effectiveMode !== "single"}
              onRecorded={handlePaymentRecorded}
            />
          </>
        )}
      </CardContent>
    </Card>
  );
}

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
function PaymentPartForm({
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
    recordMutation.mutate(
      {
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
      },
      { onSuccess: (result) => onRecorded(result, amountMinor) },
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
