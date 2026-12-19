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
  ICustomerBill,
} from "restaurant-pos-packages/interfaces/ICustomerBill";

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
  bill: ICustomerBill;
  money: (value: number) => string;
}

export default function CustomerDocumentView({
  bill,
  money,
}: CustomerDocumentViewProps) {
  const { t } = useTranslation("business");
  const formatters = useFormatting();

  const address = formatAddress(bill.venue.address);
  const isReprint = bill.copyKind === "reprint";
  const salesPointName = bill.salesPoint.name;
  const salesPointType = bill.salesPoint.type;

  return (
    <Card className="w-full max-w-4xl">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="text-base">
            {t("pos.workspace.customerBillTitle")}
          </CardTitle>
          <div className="flex items-center gap-2 text-sm">
            <span className="font-medium">
              {t("pos.workspace.billNumber", {
                number: bill.billNumber,
              })}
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
          <div className="font-medium">{bill.venue.tradeName}</div>
          {address ? (
            <div className="text-muted-foreground">{address}</div>
          ) : null}
          {bill.company.legalName ? (
            <div>
              {t("pos.workspace.billLegalName", {
                name: bill.company.legalName,
              })}
            </div>
          ) : null}
          {bill.company.taxNumber ? (
            <div>
              {t("pos.workspace.billTaxNumber", {
                number: bill.company.taxNumber,
              })}
            </div>
          ) : null}
          <div>
            {t("pos.workspace.billIssuedAt", {
              date: formatters.formatDateTime(
                bill.issuedAt,
                bill.timezone,
              ),
            })}
          </div>
          <div>
            {t("pos.workspace.billWorkDay", {
              date: formatters.formatDate(bill.workDay),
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
          {bill.batches.length > 0 ? (
            <div>
              {t("pos.workspace.billBatchCodes", {
                codes: bill.batches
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
            {bill.lines.map((line) => (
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

        {bill.taxBreakdown.length > 0 ? (
          <div className="space-y-1">
            <div className="font-medium">
              {t("pos.workspace.billTaxBreakdown")}
            </div>
            <ul className="space-y-1">
              {bill.taxBreakdown.map((row) => (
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
          {bill.payments.length === 0 ? (
            <p className="text-muted-foreground">
              {t("pos.workspace.noPayments")}
            </p>
          ) : (
            <ul className="space-y-1">
              {bill.payments.map((payment, index) => (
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
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="space-y-1 border-t border-border pt-2">
          <div className="flex items-center justify-between gap-3">
            <span>{t("pos.workspace.billTotalOwed")}</span>
            <span>{money(bill.totalOwed)}</span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span>{t("pos.workspace.billTotalSettled")}</span>
            <span>{money(bill.totalSettled)}</span>
          </div>
          <div className="flex items-center justify-between gap-3 font-medium">
            <span>{t("pos.workspace.outstandingBalance")}</span>
            <span>{money(bill.outstandingBalance)}</span>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
