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
import type { RecordPaymentResult } from "@/services/payments/paymentsService";
import type { PosOrderView } from "@/services/orders/ordersService";
import {
  useCloseZeroOwedBillMutation,
  useRequestBillMutation,
  type PosTabBatchView,
} from "@/services/salesInstances/staffTabsService";
import { asServiceRequestError } from "@/services/serviceErrors";
import { currencyMinorUnitDigits } from "restaurant-pos-packages/enums";
import type { SalesInstanceStatus } from "restaurant-pos-packages/schemas/salesInstances";
import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";

import { isChargeableLine } from "./billLines";
import PaymentPartForm from "./PaymentPartForm";
import { isTabResponsible } from "./tabResponsible";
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
  /** Receives the original issued receipt returned by a closing act. */
  onReceiptIssued?: (receipt: ICustomerReceipt) => void;
}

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
  onReceiptIssued,
}: PaySectionProps) {
  const { t } = useTranslation("business");
  const resolveError = useErrorMessage();
  const { state } = useAuth();
  const currentUserId =
    state.status === "authenticated" ? state.user?.id : undefined;
  const isResponsible = isTabResponsible(currentUserId, responsibleUserId);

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
  // The last recorded payment plus the outstanding balance it started
  // from, so the receipt can tell "refetch not landed yet" (still the
  // balance before) from "the bill moved again" (some other balance).
  const [lastResult, setLastResult] = useState<{
    result: RecordPaymentResult;
    balanceBefore: number;
  } | null>(null);
  // Bumped on every recorded payment so the payment form remounts at once
  // in every mode — including single, where nothing else in the key
  // changes until the refetch lands — closing the double-submit window
  // in which the filled form could record a second, unintended part.
  const [formEpoch, setFormEpoch] = useState(0);

  const shareCount = Number(shareCountInput);
  // Each remaining share must be worth at least one minor unit, so the
  // remaining count cannot exceed what is still owed in minor units
  // (also bounds the parts list size).
  const remainingShares = Math.trunc(shareCount) - paidPartCount;
  const shareCountValid =
    Number.isInteger(shareCount) &&
    shareCount >= 1 &&
    remainingShares >= 1 &&
    remainingShares <= outstandingMinor;

  // A blank entered row is a part still being typed, not an invalid 0:
  // it parses to NaN (blocking payment) without reading as a bad amount.
  const enteredMinor = enteredInputs.map((value) => {
    if (value.trim() === "") return Number.NaN;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? toMinorUnits(parsed, digits) : Number.NaN;
  });
  const enteredPartPending =
    enteredInputs
      .slice(paidPartCount)
      .some((value) => value.trim() === "");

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
    if (result.receipt) onReceiptIssued?.(result.receipt);
    setLastResult({ result, balanceBefore: outstandingBalance });
    setFormEpoch((current) => current + 1);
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

        {/* The receipt quotes the balance its own payment left; once the
            bill moves again (a peer payment, a send, a correction) that
            quote is stale, so it only shows while it still matches. */}
        {lastResult &&
        (outstandingBalance === lastResult.result.outstandingBalance ||
          outstandingBalance === lastResult.balanceBefore) ? (
          <Alert tone="success">
            <div>
              {lastResult.result.salesInstanceClosed
                ? t("pos.workspace.paymentRecordedClosed")
                : t("pos.workspace.paymentRecordedRemaining", {
                    amount: money(lastResult.result.outstandingBalance),
                  })}
            </div>
            {lastResult.result.payment?.tipAmount !== undefined &&
            lastResult.result.payment.tipAmount > 0 ? (
              <div>
                {t("pos.workspace.paymentTip", {
                  amount: money(lastResult.result.payment.tipAmount),
                })}
              </div>
            ) : null}
            {lastResult.result.changeAmount > 0 ? (
              <div>
                {t("pos.workspace.changeDue", {
                  amount: money(lastResult.result.changeAmount),
                })}
              </div>
            ) : null}
            {lastResult.result.keptAmount > 0 ? (
              <div>
                {t("pos.workspace.keptSurplus", {
                  amount: money(lastResult.result.keptAmount),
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
                onClick={() =>
                  closeZeroMutation.mutate(undefined, {
                    onSuccess: (result) => {
                      if (result.receipt) onReceiptIssued?.(result.receipt);
                    },
                  })
                }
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
            {!arrangementValid &&
            effectiveMode === "amount" &&
            !enteredPartPending ? (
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
              key={`${effectiveMode}-${paidPartCount}-${formEpoch}-${derived.partsMinor[0] ?? "none"}-${outstandingMinor}`}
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
