import type { z } from "zod";

import { calculateUsersReportBodySchema } from "restaurant-pos-packages/schemas/dailySalesReports";

/**
 * The dailySalesReports DTOs that shape a persisted document. The query DTO is
 * excluded: its `dailyReferenceNumber*` keys are read-only filters, not writers
 * of the model field, so the server-owned-field sweep must not flag them.
 */
export const dailySalesReportBodySchemas: Record<string, z.ZodObject> = {
  calculateUsersReportBodySchema,
};

/** Server-owned top-level DailySalesReport fields a client must never set. */
export const dailySalesReportServerOwnedFields = [
  "dailyReferenceNumber",
  "workDay",
  "isDailyReportOpen",
  "previouslyClosed",
  "edited",
  "timeCountdownToClose",
  "employeesDailySalesReport",
  "deliveryDailySalesReport",
  "selfOrderingSalesReport",
  "businessPaymentMethods",
  "dailyTotalSalesBeforeAdjustments",
  "dailyNetPaidAmount",
  "dailyTipsReceived",
  "dailyCostOfGoodsSold",
  "dailyProfit",
  "dailyCustomersServed",
  "dailyAverageCustomerExpenditure",
  "dailySoldGoods",
  "dailyVoidedGoods",
  "dailyInvitedGoods",
  "dailyTotalVoidValue",
  "dailyTotalInvitedValue",
  "dailyPosSystemCommission",
  "dailyTaxAmount",
  "dailyTipTaxAmount",
  "dailyTaxByCategory",
  "dailyManualDiscountValue",
  "dailyManualDiscountValueByReason",
  "deleted",
  "deletedAt",
  "createdAt",
  "updatedAt",
] as const;
