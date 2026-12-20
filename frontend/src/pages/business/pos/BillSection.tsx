/**
 * POS tab bill: the customer bill document once a bill has been requested,
 * plus the internal summary of sent batches with their lines, recorded
 * payments, outstanding balance, and manager corrections on sent lines.
 *
 * Lines read from the tab (sitting) read: Void/Invitation lines stay listed
 * and flagged uncharged, and billing reasons are never rendered. Managers
 * and above void, invite, or percentage-discount a sent line with a
 * closed-catalogue operational reason, or cancel it outright, through the
 * existing orders routes (see CorrectionForm); the server repeats the layer
 * and bill-edit-window checks, and every write invalidates the tab read so
 * the bill refreshes. On a closed tab only Paid lines keep their controls:
 * that is the backend's reopened-day recovery path, refused readably until
 * the day is reopened.
 */
import { useEffect, useState } from "react";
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
import { Skeleton } from "@/components/ui/skeleton";
import { captureCustomerReceiptEmailBodySchema } from "restaurant-pos-packages/schemas/customerDocuments";
import { useFormatting } from "@/hooks/useFormatting";
import { useErrorMessage } from "@/i18n/errorCopy";
import {
  useCancelSentOrderMutation,
  type PosOrderView,
} from "@/services/orders/ordersService";
import {
  canAdministerVenue,
  canManageVenue,
  useBusinessAccessSnapshotQuery,
} from "@/services/employees/employeesService";
import { asServiceRequestError } from "@/services/serviceErrors";
import {
  useBillDocumentQuery,
  useCaptureCustomerReceiptEmailMutation,
  type PosPaymentView,
  type PosTabBatchView,
} from "@/services/salesInstances/staffTabsService";
import CustomerDocumentView from "./CustomerDocumentView";
import CorrectionForm, { type CorrectionKind } from "./CorrectionForm";
import {
  canVoidOrInviteLine,
  isChargeableLine,
  isUnchargedLine,
} from "./billLines";

export interface BillSectionProps {
  businessId: string;
  salesInstanceId: string;
  batches: PosTabBatchView[];
  payments: PosPaymentView[];
  outstandingBalance: number;
  isClosed: boolean;
  /** Active bill number once the bill has been requested. */
  billNumber?: number;
  money: (value: number) => string;
  lineSummary: (order: PosOrderView) => string;
  /** Choice selections in words, as the kitchen received them. */
  choiceSummary: (order: PosOrderView) => string;
}

export default function BillSection({
  businessId,
  salesInstanceId,
  batches,
  payments,
  outstandingBalance,
  isClosed,
  billNumber,
  money,
  lineSummary,
  choiceSummary,
}: BillSectionProps) {
  const { t } = useTranslation("business");
  const formatters = useFormatting();
  const resolveError = useErrorMessage();

  const hasCustomerBill = billNumber != null;
  const billDocumentQuery = useBillDocumentQuery(
    salesInstanceId,
    hasCustomerBill,
  );
  const billDocumentFailure = asServiceRequestError(billDocumentQuery.error);
  const captureEmailMutation =
    useCaptureCustomerReceiptEmailMutation(salesInstanceId);
  const captureEmailFailure = asServiceRequestError(
    captureEmailMutation.error,
  );
  const [receiptEmail, setReceiptEmail] = useState("");
  const [receiptEmailStatus, setReceiptEmailStatus] = useState<
    "idle" | "invalid" | "saved" | "removed"
  >("idle");
  const [receiptEmailTabId, setReceiptEmailTabId] =
    useState(salesInstanceId);
  if (receiptEmailTabId !== salesInstanceId) {
    setReceiptEmailTabId(salesInstanceId);
    setReceiptEmail("");
    setReceiptEmailStatus("idle");
  }
  useEffect(() => {
    // Reset the previous tab's save error when the route switches tabs.
    captureEmailMutation.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only when the tab changes
  }, [salesInstanceId]);

  const submitReceiptEmail = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = receiptEmail.trim();
    const parsed = captureCustomerReceiptEmailBodySchema.safeParse({
      email: trimmed,
    });
    if (!parsed.success || parsed.data.email === null) {
      captureEmailMutation.reset();
      setReceiptEmailStatus("invalid");
      return;
    }
    setReceiptEmailStatus("idle");
    captureEmailMutation.mutate(parsed.data.email, {
      onSuccess: (result) => {
        setReceiptEmail(result.customerReceiptEmail ?? "");
        setReceiptEmailStatus("saved");
      },
    });
  };

  const removeReceiptEmail = () => {
    captureEmailMutation.reset();
    setReceiptEmailStatus("idle");
    captureEmailMutation.mutate(null, {
      onSuccess: () => {
        setReceiptEmail("");
        setReceiptEmailStatus("removed");
      },
    });
  };

  const savingReceiptEmail =
    captureEmailMutation.isPending && captureEmailMutation.variables !== null;
  const removingReceiptEmail =
    captureEmailMutation.isPending && captureEmailMutation.variables === null;

  const accessQuery = useBusinessAccessSnapshotQuery(businessId);
  const canCorrectSentLines =
    canManageVenue(accessQuery.data) || canAdministerVenue(accessQuery.data);

  const cancelMutation = useCancelSentOrderMutation(salesInstanceId);
  const cancelFailure = asServiceRequestError(cancelMutation.error);

  /** The line currently being corrected, if any; the form owns its fields. */
  const [correction, setCorrection] = useState<{
    orderId: string;
    kind: CorrectionKind;
  } | null>(null);

  const closeCorrection = () => setCorrection(null);

  /**
   * Controls show on an open tab, and on a closed tab only for Paid lines
   * (the reopened-day recovery the server allows); the server refuses
   * readably while the work day is still closed.
   */
  const lineCorrectable = (order: PosOrderView): boolean =>
    !isClosed || order.billingStatus === "Paid";

  let customerBillContent = null;
  if (hasCustomerBill) {
    if (billDocumentFailure) {
      customerBillContent = (
        <Alert tone="error">{resolveError(billDocumentFailure)}</Alert>
      );
    } else if (billDocumentQuery.data) {
      customerBillContent = (
        <CustomerDocumentView
          bill={billDocumentQuery.data}
          money={money}
          businessId={businessId}
          salesInstanceId={salesInstanceId}
          isPaid={isClosed}
        />
      );
    } else if (billDocumentQuery.isLoading) {
      customerBillContent = (
        <Card className="w-full max-w-4xl">
          <CardHeader>
            <Skeleton className="h-5 w-40" aria-hidden />
          </CardHeader>
          <CardContent className="space-y-2">
            <Skeleton className="h-4 w-full" aria-hidden />
            <Skeleton className="h-4 w-2/3" aria-hidden />
          </CardContent>
        </Card>
      );
    }
  }

  return (
    <>
      {customerBillContent}
      {hasCustomerBill && !isClosed ? (
        <Card className="w-full max-w-4xl">
          <CardHeader>
            <CardTitle className="text-base">
              {t("pos.workspace.customerReceiptEmailTitle")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form className="space-y-2" noValidate onSubmit={submitReceiptEmail}>
              <Label htmlFor="pos-customer-receipt-email">
                {t("pos.workspace.customerReceiptEmailLabel")}
              </Label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="pos-customer-receipt-email"
                  type="email"
                  className="max-w-sm"
                  placeholder={t(
                    "pos.workspace.customerReceiptEmailPlaceholder",
                  )}
                  value={receiptEmail}
                  onChange={(event) => {
                    setReceiptEmail(event.target.value);
                    captureEmailMutation.reset();
                    setReceiptEmailStatus("idle");
                  }}
                />
                <Button
                  type="submit"
                  variant="outline"
                  disabled={captureEmailMutation.isPending}
                >
                  {savingReceiptEmail
                    ? t("pos.workspace.savingCustomerReceiptEmail")
                    : t("pos.workspace.saveCustomerReceiptEmail")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={captureEmailMutation.isPending}
                  onClick={removeReceiptEmail}
                >
                  {removingReceiptEmail
                    ? t("pos.workspace.removingCustomerReceiptEmail")
                    : t("pos.workspace.removeCustomerReceiptEmail")}
                </Button>
              </div>
              {receiptEmailStatus === "invalid" ? (
                <Alert tone="error">
                  {t("pos.workspace.customerReceiptEmailInvalid")}
                </Alert>
              ) : null}
              {captureEmailFailure ? (
                <Alert tone="error">{resolveError(captureEmailFailure)}</Alert>
              ) : null}
              {receiptEmailStatus === "saved" ? (
                <Alert tone="success">
                  {t("pos.workspace.customerReceiptEmailSaved")}
                </Alert>
              ) : null}
              {receiptEmailStatus === "removed" ? (
                <Alert tone="success">
                  {t("pos.workspace.customerReceiptEmailRemoved")}
                </Alert>
              ) : null}
            </form>
          </CardContent>
        </Card>
      ) : null}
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
                                percentage: formatters.formatNumber(
                                  order.discountPercentage,
                                ),
                              })}
                            </span>
                          ) : null}
                        </span>
                      </div>
                      {choiceSummary(order) ? (
                        <div className="text-muted-foreground">
                          {choiceSummary(order)}
                        </div>
                      ) : null}
                      {order.comments ? (
                        <div className="text-muted-foreground">
                          {order.comments}
                        </div>
                      ) : null}
                      {canCorrectSentLines && lineCorrectable(order) ? (
                        <div className="flex flex-wrap gap-2">
                          {canVoidOrInviteLine(order) ? (
                            <>
                              <Button
                                type="button"
                                variant="outline"
                                onClick={() =>
                                  setCorrection({
                                    orderId: order._id,
                                    kind: "Void",
                                  })
                                }
                              >
                                {t("pos.workspace.voidLine")}
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                onClick={() =>
                                  setCorrection({
                                    orderId: order._id,
                                    kind: "Invitation",
                                  })
                                }
                              >
                                {t("pos.workspace.inviteLine")}
                              </Button>
                            </>
                          ) : null}
                          {isChargeableLine(order) ? (
                            <Button
                              type="button"
                              variant="outline"
                              onClick={() =>
                                setCorrection({
                                  orderId: order._id,
                                  kind: "Discount",
                                })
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
                        <CorrectionForm
                          key={`${correction.orderId}:${correction.kind}`}
                          salesInstanceId={salesInstanceId}
                          orderId={correction.orderId}
                          kind={correction.kind}
                          onClose={closeCorrection}
                        />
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
                      {/* The Cash branch label is server data ("Cash") and the
                          localized method name already says it; card brands
                          are proper nouns worth showing. */}
                      {payment.methodBranch &&
                      payment.paymentMethodType !== "Cash" ? (
                        <> · {payment.methodBranch}</>
                      ) : null}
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
    </>
  );
}
