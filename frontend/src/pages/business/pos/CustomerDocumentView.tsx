/**
 * Customer bill and receipt document renderer for the POS tab workspace.
 *
 * Presents the required-content projection returned by the server: venue and
 * Company identity, issue datetime/work day in the business timezone, sales
 * point context, bill/receipt number, reprint marker, committed lines with
 * add-ons and uncharged flags, discounts/promotions, line allergens on a
 * receipt, tax breakdown by category, batch identification codes, payments
 * with tender outcome, totals, and outstanding balance. Meal receipts also
 * render the server-rendered review QR in its own separate Review us block;
 * bills never render a review QR or handover pass.
 */
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog as DialogPrimitive } from "radix-ui";
import type { DocumentKind } from "restaurant-pos-packages/enums";
import type {
  CustomerBillAddress,
  CustomerBillLine,
  CustomerBillPayment,
  ICustomerBill,
} from "restaurant-pos-packages/interfaces/ICustomerBill";
import type {
  CustomerReceiptPayment,
  ICustomerReceipt,
} from "restaurant-pos-packages/interfaces/ICustomerReceipt";
import { forwardCustomerDocumentBodySchema } from "restaurant-pos-packages/schemas/customerDocuments";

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
import { useFormatting } from "@/hooks/useFormatting";
import { useErrorMessage } from "@/i18n/errorCopy";
import { TAX_CATEGORY_LABEL_KEYS } from "@/i18n/taxCategoryLabels";
import {
  canManageVenue,
  useBusinessAccessSnapshotQuery,
} from "@/services/employees/employeesService";
import { useForwardCustomerDocumentMutation } from "@/services/salesInstances/staffTabsService";
import { asServiceRequestError } from "@/services/serviceErrors";

type MoneyFormatter = (value: number) => string;

function formatAddress(address: CustomerBillAddress | undefined): string {
  if (!address) return "";
  const streetLine = [
    address.street,
    address.buildingNumber,
    address.doorNumber,
  ]
    .filter(Boolean)
    .join(" ");
  const locality = [address.city, address.state, address.postCode]
    .filter(Boolean)
    .join(", ");
  return [streetLine, address.complement, locality, address.country]
    .filter(Boolean)
    .join(" · ");
}

interface CustomerDocumentCommonProps {
  money: MoneyFormatter;
  businessId?: string;
  salesInstanceId?: string;
  /** True only for an already-paid issued document eligible for forwarding. */
  isPaid?: boolean;
}

export type CustomerDocumentViewProps =
  | ({ bill: ICustomerBill; receipt?: never } & CustomerDocumentCommonProps)
  | ({ bill?: never; receipt: ICustomerReceipt } & CustomerDocumentCommonProps);

type RenderedLine = CustomerBillLine & { allergens: string[] | null };
type RenderedPayment = CustomerBillPayment &
  Partial<
    Pick<
      CustomerReceiptPayment,
      "tenderedAmount" | "changeAmount" | "keptAmount"
    >
  >;

type DocumentCardProps = CustomerDocumentCommonProps &
  (
    | {
        isReceipt: true;
        document: ICustomerReceipt;
      }
    | {
        isReceipt: false;
        document: ICustomerBill;
      }
  );

export default function CustomerDocumentView(
  props: CustomerDocumentViewProps,
) {
  if (props.receipt !== undefined) {
    return (
      <DocumentCard
        key={`receipt-${props.receipt.receiptNumber}-${props.salesInstanceId ?? ""}`}
        money={props.money}
        businessId={props.businessId}
        salesInstanceId={props.salesInstanceId}
        isPaid={props.isPaid}
        isReceipt
        document={props.receipt}
      />
    );
  }
  if (props.bill !== undefined) {
    return (
      <DocumentCard
        key={`bill-${props.bill.billNumber}-${props.salesInstanceId ?? ""}`}
        money={props.money}
        businessId={props.businessId}
        salesInstanceId={props.salesInstanceId}
        isPaid={props.isPaid}
        isReceipt={false}
        document={props.bill}
      />
    );
  }
  return null;
}

function DocumentCard(props: DocumentCardProps) {
  const { t } = useTranslation("business");
  const formatters = useFormatting();
  const resolveError = useErrorMessage();
  const { money } = props;

  const document = props.document;
  const isReprint = document.copyKind === "reprint";
  const number = props.isReceipt
    ? props.document.receiptNumber
    : props.document.billNumber;
  const lines: RenderedLine[] = props.isReceipt
    ? props.document.lines
    : props.document.lines.map((line) => ({ ...line, allergens: null }));
  const payments: RenderedPayment[] = props.document.payments;
  const address = formatAddress(document.venue.address);
  const salesPointName = document.salesPoint.name;
  const salesPointType = document.salesPoint.type;

  const documentKind: DocumentKind = props.isReceipt ? "receipt" : "bill";
  const descriptionId = useId();
  const forwardEmailId = useId();
  const [forwardOpen, setForwardOpen] = useState(false);
  const [forwardEmail, setForwardEmail] = useState("");
  const [forwardEmailInvalid, setForwardEmailInvalid] = useState(false);
  const [forwardSent, setForwardSent] = useState(false);
  const accessQuery = useBusinessAccessSnapshotQuery(props.businessId);
  const showForwardAction =
    props.isPaid === true &&
    Boolean(props.businessId) &&
    Boolean(props.salesInstanceId) &&
    canManageVenue(accessQuery.data);
  const forwardMutation = useForwardCustomerDocumentMutation(
    props.salesInstanceId ?? "",
  );
  const forwardFailure = asServiceRequestError(forwardMutation.error);

  const handleForwardOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setForwardEmail("");
      setForwardEmailInvalid(false);
      forwardMutation.reset();
    }
    setForwardOpen(nextOpen);
  };

  const submitForward = (event: React.FormEvent) => {
    event.preventDefault();
    const parsed = forwardCustomerDocumentBodySchema.safeParse({
      kind: documentKind,
      email: forwardEmail,
    });
    if (!parsed.success) {
      forwardMutation.reset();
      setForwardEmailInvalid(true);
      return;
    }
    setForwardEmailInvalid(false);
    forwardMutation.mutate(parsed.data, {
      onSuccess: () => {
        setForwardOpen(false);
        setForwardEmail("");
        setForwardSent(true);
      },
    });
  };

  const receiptTenderLines = (payment: RenderedPayment) => {
    if (!props.isReceipt || payment.tenderedAmount === undefined) return null;
    const changeAmount = payment.changeAmount ?? 0;
    const keptAmount = payment.keptAmount ?? 0;
    // Tender above the amount applied to the bill means the guest tendered
    // more than the bill owed (a tip, change, or kept surplus): show the
    // outcome. An untipped tender equals the amount and stays implicit.
    return (
      <>
        {payment.tenderedAmount > payment.amount ? (
          <span className="block text-muted-foreground">
            {t("pos.workspace.receiptPaymentTendered", {
              amount: money(payment.tenderedAmount),
            })}
          </span>
        ) : null}
        {changeAmount > 0 ? (
          <span className="block text-muted-foreground">
            {t("pos.workspace.changeDue", {
              amount: money(changeAmount),
            })}
          </span>
        ) : null}
        {keptAmount > 0 ? (
          <span className="block text-muted-foreground">
            {t("pos.workspace.keptSurplus", {
              amount: money(keptAmount),
            })}
          </span>
        ) : null}
      </>
    );
  };

  return (
    <>
      <Card className="w-full max-w-4xl">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardTitle className="text-base">
              {props.isReceipt
                ? t("pos.workspace.customerReceiptTitle")
                : t("pos.workspace.customerBillTitle")}
            </CardTitle>
            <div className="flex items-center gap-2 text-sm">
              <span className="font-medium">
                {props.isReceipt
                  ? t("pos.workspace.receiptNumber", { number })
                  : t("pos.workspace.billNumber", { number })}
              </span>
              {isReprint ? (
                <span className="rounded border border-border px-2 py-0.5 text-muted-foreground">
                  {t("pos.workspace.reprint")}
                </span>
              ) : null}
              {showForwardAction ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    forwardMutation.reset();
                    setForwardSent(false);
                    setForwardOpen(true);
                  }}
                >
                  {t("pos.workspace.forwardCopy")}
                </Button>
              ) : null}
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          {forwardSent && showForwardAction ? (
            <Alert tone="success">
              {t("pos.workspace.forwardSuccess")}
            </Alert>
          ) : null}
          <div className="space-y-1">
            <div className="font-medium">{document.venue.tradeName}</div>
            {address ? (
              <div className="text-muted-foreground">{address}</div>
            ) : null}
            {document.company.legalName ? (
              <div>
                {t("pos.workspace.billLegalName", {
                  name: document.company.legalName,
                })}
              </div>
            ) : null}
            {document.company.taxNumber ? (
              <div>
                {t("pos.workspace.billTaxNumber", {
                  number: document.company.taxNumber,
                })}
              </div>
            ) : null}
            <div>
              {t("pos.workspace.billIssuedAt", {
                date: formatters.formatDateTime(
                  document.issuedAt,
                  document.timezone,
                ),
              })}
            </div>
            <div>
              {t("pos.workspace.billWorkDay", {
                date: formatters.formatDate(document.workDay),
              })}
            </div>
            {salesPointName ? (
              <div>
                {salesPointType
                  ? t("pos.workspace.billSalesPointWithType", {
                      name: salesPointName,
                      type: salesPointType,
                    })
                  : t("pos.workspace.billSalesPoint", { name: salesPointName })}
              </div>
            ) : null}
            {document.batches.length > 0 ? (
              <div>
                {t("pos.workspace.billBatchCodes", {
                  codes: document.batches
                    .map((batch) => batch.identificationCode)
                    .join(", "),
                })}
              </div>
            ) : null}
          </div>

          <div className="space-y-1">
            <div className="font-medium">
              {t("pos.workspace.billItems")}
            </div>
            <ul className="space-y-2">
              {lines.map((line) => (
                <li key={line.orderId} className="space-y-1">
                  <div className="flex items-start justify-between gap-3">
                    <span>
                      {line.mainGoodName}
                      {line.billingStatus !== "Open" ? (
                        <span className="ml-2 font-medium">
                          {t(
                            `pos.workspace.billingStatus.${line.billingStatus}`,
                          )}
                        </span>
                      ) : null}
                      {line.uncharged ? (
                        <span className="ml-2 text-muted-foreground">
                          {t("pos.workspace.uncharged")}
                        </span>
                      ) : null}
                    </span>
                    <span className="text-right">
                      <span className="font-medium">{money(line.netAmount)}</span>
                      {line.grossAmount !== line.netAmount ? (
                        <span className="text-muted-foreground">
                          {" "}
                          ({money(line.grossAmount)})
                        </span>
                      ) : null}
                    </span>
                  </div>
                  {line.addOnNames.length > 0 ? (
                    <div className="text-muted-foreground">
                      {t("pos.workspace.billAddOns", {
                        names: line.addOnNames.join(", "),
                      })}
                    </div>
                  ) : null}
                  {line.allergens !== null ? (
                    <div className="text-muted-foreground">
                      {line.allergens.length > 0
                        ? t("pos.workspace.receiptAllergens", {
                            allergens: line.allergens.join(", "),
                          })
                        : t("pos.workspace.receiptNoAllergens")}
                    </div>
                  ) : null}
                  {line.promotionName ? (
                    <div className="text-muted-foreground">
                      {t("pos.workspace.promotionApplied", {
                        name: line.promotionName,
                      })}
                    </div>
                  ) : null}
                  {line.manualDiscountPercentage !== undefined ? (
                    <div className="text-muted-foreground">
                      {t("pos.workspace.manualDiscountApplied", {
                        percentage: formatters.formatNumber(
                          line.manualDiscountPercentage,
                        ),
                      })}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>

          {document.taxBreakdown.length > 0 ? (
            <div className="space-y-1">
              <div className="font-medium">
                {t("pos.workspace.billTaxBreakdown")}
              </div>
              <ul className="space-y-1">
                {document.taxBreakdown.map((row) => (
                  <li
                    key={row.category}
                    className="flex items-center justify-between gap-3"
                  >
                    <span>{t(TAX_CATEGORY_LABEL_KEYS[row.category])}</span>
                    <span className="text-right">
                      <span className="font-medium">{money(row.taxAmount)}</span>
                      <span className="block text-muted-foreground">
                        {t("pos.workspace.billTaxableAtRate", {
                          amount: money(row.taxableAmount),
                          rate: formatters.formatNumber(row.ratePercent),
                        })}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="space-y-1">
            <div className="font-medium">
              {t("pos.workspace.paymentsTitle")}
            </div>
            {payments.length === 0 ? (
              <p className="text-muted-foreground">
                {t("pos.workspace.noPayments")}
              </p>
            ) : (
              <ul className="space-y-1">
                {payments.map((payment, index) => (
                  <li
                    key={`${payment.paymentMethodType}-${payment.amount}-${index}`}
                    className="flex items-center justify-between gap-3"
                  >
                    <span>
                      {t(
                        `pos.workspace.paymentMethods.${payment.paymentMethodType}`,
                      )}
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
                      {receiptTenderLines(payment)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="space-y-1 border-t border-border pt-2">
            <div className="flex items-center justify-between gap-3">
              <span>{t("pos.workspace.billTotalOwed")}</span>
              <span>{money(document.totalOwed)}</span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span>{t("pos.workspace.billTotalSettled")}</span>
              <span>{money(document.totalSettled)}</span>
            </div>
            <div className="flex items-center justify-between gap-3 font-medium">
              <span>{t("pos.workspace.outstandingBalance")}</span>
              <span>{money(document.outstandingBalance)}</span>
            </div>
          </div>

          {props.isReceipt ? (
            <section
              aria-label={t("pos.workspace.reviewUs")}
              className="space-y-2 rounded-md border border-border p-3"
            >
              <h3 className="font-medium">{t("pos.workspace.reviewUs")}</h3>
              <img
                src={props.document.reviewQr.qrDataUrl}
                alt={t("pos.workspace.reviewQrAlt")}
                className="h-40 w-40"
              />
            </section>
          ) : null}
        </CardContent>
      </Card>
      {showForwardAction ? (
        <DialogPrimitive.Root
          open={forwardOpen}
          modal={false}
          onOpenChange={handleForwardOpenChange}
        >
          <DialogPrimitive.Portal>
            <div
              className="fixed inset-0 z-overlay bg-overlay"
              aria-hidden
            />
            <DialogPrimitive.Content
              aria-describedby={descriptionId}
              className="fixed left-1/2 top-1/2 z-modal dialog-width max-w-md -translate-x-1/2 -translate-y-1/2 rounded-md border border-border bg-popover p-5 shadow-lg outline-none"
            >
              <DialogPrimitive.Title className="text-base font-semibold text-popover-foreground">
                {t("pos.workspace.forwardDialogTitle")}
              </DialogPrimitive.Title>
              <DialogPrimitive.Description
                id={descriptionId}
                className="mt-2 text-sm text-muted-foreground"
              >
                {t("pos.workspace.forwardDialogDescription")}
              </DialogPrimitive.Description>
              <form
                className="mt-4 space-y-3"
                noValidate
                onSubmit={submitForward}
              >
                <div className="space-y-2">
                  <Label htmlFor={forwardEmailId}>
                    {t("pos.workspace.forwardEmailLabel")}
                  </Label>
                  <Input
                    id={forwardEmailId}
                    type="email"
                    placeholder={t(
                      "pos.workspace.customerReceiptEmailPlaceholder",
                    )}
                    value={forwardEmail}
                    disabled={forwardMutation.isPending}
                    onChange={(event) => {
                      setForwardEmail(event.target.value);
                      forwardMutation.reset();
                      setForwardEmailInvalid(false);
                    }}
                  />
                </div>
                {forwardEmailInvalid ? (
                  <Alert tone="error">
                    {t("pos.workspace.customerReceiptEmailInvalid")}
                  </Alert>
                ) : null}
                {forwardFailure ? (
                  <Alert tone="error">
                    {resolveError(forwardFailure)}
                  </Alert>
                ) : null}
                <div className="flex flex-wrap justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={forwardMutation.isPending}
                    onClick={() => handleForwardOpenChange(false)}
                  >
                    {t("pos.workspace.forwardCancel")}
                  </Button>
                  <Button type="submit" disabled={forwardMutation.isPending}>
                    {forwardMutation.isPending
                      ? t("pos.workspace.forwardSending")
                      : t("pos.workspace.forwardSend")}
                  </Button>
                </div>
              </form>
            </DialogPrimitive.Content>
          </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
      ) : null}
    </>
  );
}
