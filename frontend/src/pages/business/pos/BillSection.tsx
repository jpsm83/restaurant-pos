/**
 * POS tab bill: sent batches with their lines, recorded payments, and the
 * outstanding balance, plus manager corrections on sent lines.
 *
 * Lines read from the tab (sitting) read: Void/Invitation lines stay listed
 * and flagged uncharged, and billing reasons are never rendered. Managers
 * and above void, invite, or percentage-discount a sent line with a
 * closed-catalogue operational reason, or cancel it outright, through the
 * existing orders routes; the server repeats the layer and bill-edit-window
 * checks, and every write invalidates the tab read so the bill refreshes.
 * On a closed tab only Paid lines keep their controls: that is the backend's
 * reopened-day recovery path, refused readably until the day is reopened.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useErrorMessage } from "@/i18n/errorCopy";
import {
  useApplyManualDiscountMutation,
  useCancelSentOrderMutation,
  useInviteSentOrderMutation,
  useVoidSentOrderMutation,
  type PosOrderView,
} from "@/services/orders/ordersService";
import {
  canAdministerVenue,
  canManageVenue,
  useBusinessAccessSnapshotQuery,
} from "@/services/employees/employeesService";
import { ServiceRequestError } from "@/services/serviceErrors";
import type {
  PosPaymentView,
  PosTabBatchView,
} from "@/services/salesInstances/staffTabsService";
import { unchargedBillingStatusEnums } from "restaurant-pos-packages/enums";
import {
  OPERATIONAL_REASON_ACTS,
  OPERATIONAL_REASON_CATALOGUES,
  type OperationalReasonAct,
} from "restaurant-pos-packages/operationalReasons";

function failureOf(error: unknown): ServiceRequestError | null {
  return error instanceof ServiceRequestError ? error : null;
}

type CorrectionKind = "Void" | "Invitation" | "Discount";

/** The open correction form: target line, act, and its reason fields. */
interface CorrectionFormState {
  orderId: string;
  kind: CorrectionKind;
  reason: string;
  note: string;
  discountPercentage: string;
}

const CORRECTION_ACTS: Record<CorrectionKind, OperationalReasonAct> = {
  Void: OPERATIONAL_REASON_ACTS.VOID,
  Invitation: OPERATIONAL_REASON_ACTS.INVITATION,
  Discount: OPERATIONAL_REASON_ACTS.MANUAL_DISCOUNT,
};

const isUnchargedLine = (order: PosOrderView): boolean =>
  order.billingStatus !== undefined &&
  (unchargedBillingStatusEnums as readonly string[]).includes(
    order.billingStatus,
  );

/** Void/invitation apply while the line is still chargeable. */
const canVoidOrInviteLine = (order: PosOrderView): boolean =>
  !isUnchargedLine(order);

/** Only a still-open line can take a manual discount. */
const canDiscountLine = (order: PosOrderView): boolean =>
  order.billingStatus === undefined || order.billingStatus === "Open";

export interface BillSectionProps {
  businessId: string;
  salesInstanceId: string;
  batches: PosTabBatchView[];
  payments: PosPaymentView[];
  outstandingBalance: number;
  isClosed: boolean;
  money: (value: number) => string;
  lineSummary: (order: PosOrderView) => string;
}

export default function BillSection({
  businessId,
  salesInstanceId,
  batches,
  payments,
  outstandingBalance,
  isClosed,
  money,
  lineSummary,
}: BillSectionProps) {
  const { t } = useTranslation("business");
  const resolveError = useErrorMessage();

  const accessQuery = useBusinessAccessSnapshotQuery(businessId);
  const canCorrectSentLines =
    canManageVenue(accessQuery.data) || canAdministerVenue(accessQuery.data);

  const voidMutation = useVoidSentOrderMutation(salesInstanceId);
  const inviteMutation = useInviteSentOrderMutation(salesInstanceId);
  const cancelMutation = useCancelSentOrderMutation(salesInstanceId);
  const discountMutation = useApplyManualDiscountMutation(salesInstanceId);

  const [correction, setCorrection] = useState<CorrectionFormState | null>(
    null,
  );

  const patchCorrection = (patch: Partial<CorrectionFormState>) =>
    setCorrection((current) =>
      current ? { ...current, ...patch } : current,
    );

  const openCorrection = (orderId: string, kind: CorrectionKind) => {
    voidMutation.reset();
    inviteMutation.reset();
    discountMutation.reset();
    setCorrection({
      orderId,
      kind,
      reason: "",
      note: "",
      discountPercentage: "",
    });
  };

  const closeCorrection = () => setCorrection(null);

  const discountPercentageValue = Number(correction?.discountPercentage ?? "");
  const discountPercentageValid =
    Number.isFinite(discountPercentageValue) &&
    discountPercentageValue > 0 &&
    discountPercentageValue <= 100;

  const submitCorrection = (event: React.FormEvent) => {
    event.preventDefault();
    if (!correction || !correction.reason) return;
    const reason = {
      reasonCode: correction.reason,
      ...(correction.reason === "other" && correction.note.trim()
        ? { reasonNote: correction.note.trim() }
        : {}),
    };
    if (correction.kind === "Discount") {
      if (!discountPercentageValid) return;
      discountMutation.mutate(
        {
          orderId: correction.orderId,
          body: { discountPercentage: discountPercentageValue, ...reason },
        },
        { onSuccess: closeCorrection },
      );
      return;
    }
    const mutation =
      correction.kind === "Void" ? voidMutation : inviteMutation;
    mutation.mutate(
      { orderId: correction.orderId, body: reason },
      { onSuccess: closeCorrection },
    );
  };

  const correctionFailure =
    failureOf(voidMutation.error) ??
    failureOf(inviteMutation.error) ??
    failureOf(discountMutation.error);
  const cancelFailure = failureOf(cancelMutation.error);

  /**
   * Controls show on an open tab, and on a closed tab only for Paid lines
   * (the reopened-day recovery the server allows); the server refuses
   * readably while the work day is still closed.
   */
  const lineCorrectable = (order: PosOrderView): boolean =>
    !isClosed || order.billingStatus === "Paid";

  return (
    <Card className="w-full max-w-4xl">
      <CardHeader>
        <CardTitle className="text-base">
          {t("pos.workspace.billTitle")}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {batches.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("pos.workspace.noSentBatches")}
          </p>
        ) : (
          batches.map((batch, batchIndex) => (
            <div
              key={`${batch.identificationCode}-${batchIndex}`}
              className="space-y-1 rounded-md border border-border p-3 text-sm"
            >
              <div className="font-medium">
                {t("pos.workspace.batchCode", {
                  code: batch.identificationCode,
                })}
              </div>
              <ul className="space-y-1">
                {batch.orders.map((order) => (
                  <li key={order._id} className="space-y-2">
                    <div className="flex items-center justify-between gap-3">
                      <span>
                        {lineSummary(order)}
                        {order.billingStatus &&
                        order.billingStatus !== "Open" ? (
                          <span className="ml-2 font-medium">
                            {t(
                              `pos.workspace.billingStatus.${order.billingStatus}`,
                            )}
                          </span>
                        ) : null}
                        {isUnchargedLine(order) ? (
                          <span className="ml-2 text-muted-foreground">
                            {t("pos.workspace.uncharged")}
                          </span>
                        ) : null}
                      </span>
                      <span className="text-right">
                        <span className="font-medium">
                          {money(order.orderNetPrice)}
                        </span>
                        {order.orderGrossPrice !== order.orderNetPrice ? (
                          <span className="text-muted-foreground">
                            {" "}
                            ({money(order.orderGrossPrice)})
                          </span>
                        ) : null}
                        {order.promotionApplyed ? (
                          <span className="block text-muted-foreground">
                            {t("pos.workspace.promotionApplied", {
                              name: order.promotionApplyed,
                            })}
                          </span>
                        ) : null}
                        {order.discountPercentage !== undefined ? (
                          <span className="block text-muted-foreground">
                            {t("pos.workspace.manualDiscountApplied", {
                              percentage: order.discountPercentage,
                            })}
                          </span>
                        ) : null}
                      </span>
                    </div>
                    {canCorrectSentLines && lineCorrectable(order) ? (
                      <div className="flex flex-wrap gap-2">
                        {canVoidOrInviteLine(order) ? (
                          <>
                            <Button
                              type="button"
                              variant="outline"
                              onClick={() =>
                                openCorrection(order._id, "Void")
                              }
                            >
                              {t("pos.workspace.voidLine")}
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              onClick={() =>
                                openCorrection(order._id, "Invitation")
                              }
                            >
                              {t("pos.workspace.inviteLine")}
                            </Button>
                          </>
                        ) : null}
                        {canDiscountLine(order) ? (
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() =>
                              openCorrection(order._id, "Discount")
                            }
                          >
                            {t("pos.workspace.discountLine")}
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          variant="outline"
                          disabled={cancelMutation.isPending}
                          onClick={() =>
                            cancelMutation.mutate(order._id, {
                              onSuccess: () =>
                                setCorrection((current) =>
                                  current?.orderId === order._id
                                    ? null
                                    : current,
                                ),
                            })
                          }
                        >
                          {t("pos.workspace.cancelLine")}
                        </Button>
                      </div>
                    ) : null}
                    {cancelMutation.variables === order._id &&
                    cancelFailure ? (
                      <Alert tone="error">
                        {resolveError(cancelFailure)}
                      </Alert>
                    ) : null}
                    {correction?.orderId === order._id ? (
                      <form
                        className="flex flex-wrap items-end gap-2"
                        onSubmit={submitCorrection}
                      >
                        {correction.kind === "Discount" ? (
                          <div className="space-y-1">
                            <Label
                              htmlFor={`correction-discount-${order._id}`}
                            >
                              {t("pos.workspace.discountPercentage")}
                            </Label>
                            <Input
                              id={`correction-discount-${order._id}`}
                              type="number"
                              step="any"
                              inputMode="decimal"
                              value={correction.discountPercentage}
                              onChange={(event) =>
                                patchCorrection({
                                  discountPercentage: event.target.value,
                                })
                              }
                            />
                          </div>
                        ) : null}
                        <div className="space-y-1">
                          <Label htmlFor={`correction-reason-${order._id}`}>
                            {t("pos.workspace.correctionReason")}
                          </Label>
                          <Select
                            value={correction.reason || undefined}
                            onValueChange={(reason) =>
                              patchCorrection({ reason })
                            }
                          >
                            <SelectTrigger
                              id={`correction-reason-${order._id}`}
                              className="min-w-48"
                            >
                              <SelectValue
                                placeholder={t(
                                  "pos.workspace.correctionSelectReason",
                                )}
                              />
                            </SelectTrigger>
                            <SelectContent>
                              {OPERATIONAL_REASON_CATALOGUES[
                                CORRECTION_ACTS[correction.kind]
                              ]
                                .filter((entry) => !entry.retired)
                                .map((entry) => (
                                  <SelectItem
                                    key={entry.code}
                                    value={entry.code}
                                  >
                                    {t(`pos.workspace.reasons.${entry.code}`)}
                                  </SelectItem>
                                ))}
                            </SelectContent>
                          </Select>
                        </div>
                        {correction.reason === "other" ? (
                          <div className="space-y-1">
                            <Label htmlFor={`correction-note-${order._id}`}>
                              {t("pos.workspace.correctionReasonNote")}
                            </Label>
                            <Input
                              id={`correction-note-${order._id}`}
                              value={correction.note}
                              onChange={(event) =>
                                patchCorrection({ note: event.target.value })
                              }
                            />
                          </div>
                        ) : null}
                        <Button
                          type="submit"
                          disabled={
                            !correction.reason ||
                            (correction.kind === "Discount" &&
                              !discountPercentageValid) ||
                            voidMutation.isPending ||
                            inviteMutation.isPending ||
                            discountMutation.isPending
                          }
                        >
                          {t("pos.workspace.applyCorrection")}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={closeCorrection}
                        >
                          {t("pos.workspace.cancelCorrection")}
                        </Button>
                        {correctionFailure ? (
                          <Alert tone="error" className="w-full">
                            {resolveError(correctionFailure)}
                          </Alert>
                        ) : null}
                      </form>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
        <div className="space-y-1">
          <div className="text-sm font-medium">
            {t("pos.workspace.paymentsTitle")}
          </div>
          {payments.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("pos.workspace.noPayments")}
            </p>
          ) : (
            <ul className="space-y-1 text-sm">
              {payments.map((payment, paymentIndex) => (
                <li
                  key={payment._id ?? paymentIndex}
                  className="flex items-center justify-between gap-3"
                >
                  <span>
                    {t(
                      `pos.workspace.paymentMethods.${payment.paymentMethodType}`,
                    )}
                    {payment.methodBranch ? ` · ${payment.methodBranch}` : null}
                  </span>
                  <span className="text-right">
                    <span className="font-medium">{money(payment.amount)}</span>
                    {payment.tipAmount ? (
                      <span className="block text-muted-foreground">
                        {t("pos.workspace.paymentTip", {
                          amount: money(payment.tipAmount),
                        })}
                      </span>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex items-center justify-between text-sm">
          <span className="font-medium">
            {t("pos.workspace.outstandingBalance")}
          </span>
          <span className="font-medium">{money(outstandingBalance)}</span>
        </div>
      </CardContent>
    </Card>
  );
}
