/**
 * Customer bill and receipt document renderer for the POS tab workspace.
 *
 * Presents the required-content projection returned by the server: venue and
 * Company identity, issue datetime/work day in the business timezone, sales
 * point context, bill/receipt number, supersedes and reprint markers,
 * committed lines with
 * add-ons and uncharged flags, discounts/promotions, line allergens on a
 * receipt, tax breakdown by category, batch identification codes, payments
 * with tender outcome, totals, and outstanding balance. Meal receipts also
 * render the server-rendered review QR in its own separate Review us block;
 * bills never render a review QR or handover pass.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  CustomerBillLine,
  CustomerBillPayment,
  ICustomerBill,
} from "restaurant-pos-packages/interfaces/ICustomerBill";
import type {
  CustomerReceiptPayment,
  ICustomerReceipt,
} from "restaurant-pos-packages/interfaces/ICustomerReceipt";
import { formatCustomerBillAddress } from "restaurant-pos-packages/utils/customerDocumentAddress";

import { Alert } from "@/components/ui/alert";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useFormatting } from "@/hooks/useFormatting";
import { useIdentityReset } from "@/hooks/useIdentityReset";
import { TAX_CATEGORY_LABEL_KEYS } from "@/i18n/taxCategoryLabels";
import {
  ForwardCustomerDocumentAction,
  type CustomerDocumentForwardTarget,
} from "./ForwardCustomerDocumentAction";

interface CustomerDocumentCommonProps {
  /** Present only when the issued document is already paid and forwardable. */
  forwardTarget?: CustomerDocumentForwardTarget;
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
    | { kind: "receipt"; document: ICustomerReceipt }
    | { kind: "bill"; document: ICustomerBill }
  );

export default function CustomerDocumentView(
  props: CustomerDocumentViewProps,
) {
  if (props.receipt !== undefined) {
    return (
      <DocumentCard
        kind="receipt"
        document={props.receipt}
        forwardTarget={props.forwardTarget}
      />
    );
  }
  if (props.bill !== undefined) {
    return (
      <DocumentCard
        kind="bill"
        document={props.bill}
        forwardTarget={props.forwardTarget}
      />
    );
  }
  return null;
}

function DocumentCard(props: DocumentCardProps) {
  const { t } = useTranslation("business");
  const formatters = useFormatting();
  const document = props.document;
  const documentMoney = (value: number) =>
    formatters.formatCurrency(value, document.currency);
  const isReprint = document.copyKind === "reprint";
  const number =
    props.kind === "receipt"
      ? props.document.receiptNumber
      : props.document.billNumber;
  const supersedesNumber = document.supersedesNumber;
  const lines: RenderedLine[] =
    props.kind === "receipt"
      ? props.document.lines
      : props.document.lines.map((line) => ({ ...line, allergens: null }));
  const payments: RenderedPayment[] = props.document.payments;
  const address = formatCustomerBillAddress(document.venue.address);
  const salesPointName = document.salesPoint.name;
  const salesPointType = document.salesPoint.type;
  const salesPointTypeLabel = salesPointType
    ? t(`salesPoints.types.${salesPointType}`, {
        defaultValue: salesPointType,
      })
    : undefined;

  const documentIdentity = `${props.kind}:${props.forwardTarget?.salesInstanceId ?? ""}:${number}`;
  const [forwardSent, setForwardSent] = useState(false);
  useIdentityReset(documentIdentity, () => setForwardSent(false));

  const receiptTenderLines = (payment: RenderedPayment) => {
    if (props.kind !== "receipt" || payment.tenderedAmount === undefined) return null;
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
              amount: documentMoney(payment.tenderedAmount),
            })}
          </span>
        ) : null}
        {changeAmount > 0 ? (
          <span className="block text-muted-foreground">
            {t("pos.workspace.changeDue", {
              amount: documentMoney(changeAmount),
            })}
          </span>
        ) : null}
        {keptAmount > 0 ? (
          <span className="block text-muted-foreground">
            {t("pos.workspace.keptSurplus", {
              amount: documentMoney(keptAmount),
            })}
          </span>
        ) : null}
      </>
    );
  };

  return (
    <Card className="w-full max-w-4xl">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="text-base">
            {props.kind === "receipt"
              ? t("pos.workspace.customerReceiptTitle")
              : t("pos.workspace.customerBillTitle")}
          </CardTitle>
          <div className="flex items-center gap-2 text-sm">
            <span className="font-medium">
              {props.kind === "receipt"
                ? t("pos.workspace.receiptNumber", { number })
                : t("pos.workspace.billNumber", { number })}
            </span>
            {props.kind === "receipt" &&
            props.document.billNumber !== undefined ? (
              <span className="rounded border border-border px-2 py-0.5 text-muted-foreground">
                {t("pos.workspace.billNumber", {
                  number: props.document.billNumber,
                })}
              </span>
            ) : null}
            {supersedesNumber !== undefined ? (
              <span className="rounded border border-border px-2 py-0.5 text-muted-foreground">
                {t("pos.workspace.supersedes", {
                  number: supersedesNumber,
                })}
              </span>
            ) : null}
            {isReprint ? (
              <span className="rounded border border-border px-2 py-0.5 text-muted-foreground">
                {t("pos.workspace.reprint")}
              </span>
            ) : null}
            {props.forwardTarget ? (
              <ForwardCustomerDocumentAction
                target={props.forwardTarget}
                kind={props.kind}
                number={number}
                onForwardedChange={setForwardSent}
              />
            ) : null}
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {forwardSent && props.forwardTarget ? (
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
              {salesPointTypeLabel
                ? t("pos.workspace.billSalesPointWithType", {
                    name: salesPointName,
                    type: salesPointTypeLabel,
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
                    <span className="font-medium">{documentMoney(line.netAmount)}</span>
                    {line.grossAmount !== line.netAmount ? (
                      <span className="text-muted-foreground">
                        {" "}
                        ({documentMoney(line.grossAmount)})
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
                    <span className="font-medium">{documentMoney(row.taxAmount)}</span>
                    <span className="block text-muted-foreground">
                      {t("pos.workspace.billTaxableAtRate", {
                        amount: documentMoney(row.taxableAmount),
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
                    <span className="font-medium">{documentMoney(payment.amount)}</span>
                    {payment.tipAmount ? (
                      <span className="block text-muted-foreground">
                        {t("pos.workspace.paymentTip", {
                          amount: documentMoney(payment.tipAmount),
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
            <span>{documentMoney(document.totalOwed)}</span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span>{t("pos.workspace.billTotalSettled")}</span>
            <span>{documentMoney(document.totalSettled)}</span>
          </div>
          <div className="flex items-center justify-between gap-3 font-medium">
            <span>{t("pos.workspace.outstandingBalance")}</span>
            <span>{documentMoney(document.outstandingBalance)}</span>
          </div>
        </div>

        {props.kind === "receipt" ? (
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
  );
}
