/**
 * Customer bill document renderer for the POS tab workspace.
 *
 * Presents the required-content projection returned by the server: venue and
 * Company identity, issue datetime/work day in the business timezone, sales
 * point context, bill number, reprint marker, committed lines with add-ons
 * and uncharged flags, discounts/promotions, tax breakdown by category,
 * batch identification codes, payments applied, totals, and outstanding
 * balance. It never renders a review QR or handover pass.
 */
import { useTranslation } from "react-i18next";
import type {
  CustomerBillAddress,
  CustomerBillLine,
  ICustomerBill,
} from "restaurant-pos-packages/interfaces/ICustomerBill";
import type {
  CustomerReceiptLine,
  ICustomerReceipt,
} from "restaurant-pos-packages/interfaces/ICustomerReceipt";

import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useFormatting } from "@/hooks/useFormatting";
import { TAX_CATEGORY_LABEL_KEYS } from "@/i18n/taxCategoryLabels";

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

export interface CustomerDocumentViewProps {
  bill?: ICustomerBill;
  receipt?: ICustomerReceipt;
  money: (value: number) => string;
}

export default function CustomerDocumentView({
  bill,
  receipt,
  money,
}: CustomerDocumentViewProps) {
  const { t } = useTranslation("business");
  const formatters = useFormatting();

  const document = receipt ?? bill;
  if (!document) return null;
  const isReceipt = receipt !== undefined;
  const lines: Array<CustomerBillLine | CustomerReceiptLine> = document.lines;
  const address = formatAddress(document.venue.address);
  const isReprint = document.copyKind === "reprint";
  const salesPointName = document.salesPoint.name;
  const salesPointType = document.salesPoint.type;
  const number = isReceipt ? receipt.receiptNumber : (bill?.billNumber ?? 0);

  return (
    <Card className="w-full max-w-4xl">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="text-base">
            {isReceipt
              ? t("pos.workspace.customerReceiptTitle")
              : t("pos.workspace.customerBillTitle")}
          </CardTitle>
          <div className="flex items-center gap-2 text-sm">
            <span className="font-medium">
              {isReceipt
                ? t("pos.workspace.receiptNumber", { number })
                : t("pos.workspace.billNumber", { number })}
            </span>
            {isReprint ? (
              <span className="rounded border border-border px-2 py-0.5 text-muted-foreground">
                {t("pos.workspace.reprint")}
              </span>
            ) : null}
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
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
                {isReceipt ? (
                  <div className="text-muted-foreground">
                    {(line as CustomerReceiptLine).allergens.length > 0
                      ? t("pos.workspace.receiptAllergens", {
                          allergens: (line as CustomerReceiptLine).allergens.join(
                            ", ",
                          ),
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
          {document.payments.length === 0 ? (
            <p className="text-muted-foreground">
              {t("pos.workspace.noPayments")}
            </p>
          ) : (
            <ul className="space-y-1">
              {document.payments.map((payment, index) => (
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
                    {isReceipt &&
                    "tenderedAmount" in payment &&
                    payment.tenderedAmount > payment.amount ? (
                      <span className="block text-muted-foreground">
                        {t("pos.workspace.receiptPaymentTendered", {
                          amount: money(payment.tenderedAmount),
                        })}
                      </span>
                    ) : null}
                    {isReceipt &&
                    "changeAmount" in payment &&
                    payment.changeAmount > 0 ? (
                      <span className="block text-muted-foreground">
                        {t("pos.workspace.changeDue", {
                          amount: money(payment.changeAmount),
                        })}
                      </span>
                    ) : null}
                    {isReceipt &&
                    "keptAmount" in payment &&
                    payment.keptAmount > 0 ? (
                      <span className="block text-muted-foreground">
                        {t("pos.workspace.keptSurplus", {
                          amount: money(payment.keptAmount),
                        })}
                      </span>
                    ) : null}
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
      </CardContent>
    </Card>
  );
}
