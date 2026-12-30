/**
 * No request body accepts a client paymentId: delivery and self-ordering pay
 * use the shared Idempotency-Key header instead (ADR-0020).
 */
import { describe, expect, it } from "vitest";

import {
  changePasswordBodySchema,
  confirmEmailBodySchema,
  confirmEmailChangeBodySchema,
  googleAuthBodySchema,
  loginBodySchema,
  requestEmailChangeBodySchema,
  requestEmailConfirmationBodySchema,
  requestPasswordResetBodySchema,
  resetPasswordBodySchema,
  setModeBodySchema,
  signupBodySchema,
} from "restaurant-pos-packages/schemas/auth";
import {
  createBusinessBodySchema,
  updateBusinessBodySchema,
} from "restaurant-pos-packages/schemas/business";
import {
  createBusinessGoodBodySchema,
  updateBusinessGoodBodySchema,
} from "restaurant-pos-packages/schemas/businessGood";
import { updateMonthlyBusinessReportBodySchema } from "restaurant-pos-packages/schemas/businessReports";
import {
  createChoiceGroupBodySchema,
  updateChoiceGroupBodySchema,
} from "restaurant-pos-packages/schemas/choiceGroup";
import { updateCompanyBodySchema } from "restaurant-pos-packages/schemas/company";
import {
  captureCustomerReceiptEmailBodySchema,
  forwardCustomerDocumentBodySchema,
} from "restaurant-pos-packages/schemas/customerDocuments";
import { calculateUsersReportBodySchema } from "restaurant-pos-packages/schemas/dailySalesReports";
import {
  createEmployeeBodySchema,
  hireEmployeeFormSchema,
  patchEmployeeBodySchema,
} from "restaurant-pos-packages/schemas/employee";
import {
  advanceFulfilmentBodySchema,
  applyManualDiscountBodySchema,
  createDraftOrderBodySchema,
  editDraftOrderBodySchema,
  sendBatchBodySchema,
  voidOrInvitationBodySchema,
} from "restaurant-pos-packages/schemas/orders";
import { recordPaymentBodySchema } from "restaurant-pos-packages/schemas/payment";
import {
  createPromotionBodySchema,
  updatePromotionBodySchema,
} from "restaurant-pos-packages/schemas/promotions";
import {
  addPurchaseItemBodySchema,
  createPurchaseBodySchema,
  deletePurchaseItemBodySchema,
  editPurchaseItemBodySchema,
  updatePurchaseBodySchema,
} from "restaurant-pos-packages/schemas/purchase";
import { createRatingBodySchema } from "restaurant-pos-packages/schemas/ratings";
import {
  createReservationBodySchema,
  updateReservationBodySchema,
} from "restaurant-pos-packages/schemas/reservations";
import {
  createDeliveryOrderBodySchema,
  createSalesInstanceBodySchema,
  createSelfOrderBodySchema,
  openSelfOrderingTableBodySchema,
  patchStaffTabBodySchema,
  transferSalesPointBodySchema,
  updateSalesInstanceBodySchema,
} from "restaurant-pos-packages/schemas/salesInstances";
import {
  createSalesPointBodySchema,
  updateSalesPointBodySchema,
} from "restaurant-pos-packages/schemas/salesPoints";
import {
  addEmployeeBodySchema,
  createScheduleBodySchema,
  deleteEmployeeBodySchema,
  updateEmployeeBodySchema,
  updateScheduleBodySchema,
} from "restaurant-pos-packages/schemas/schedules";
import {
  createSupplierBodySchema,
  updateSupplierBodySchema,
} from "restaurant-pos-packages/schemas/supplier";
import {
  createSupplierGoodBodySchema,
  updateSupplierGoodBodySchema,
} from "restaurant-pos-packages/schemas/supplierGood";
import {
  createSubcategoryBodySchema,
  updateSubcategoryBodySchema,
} from "restaurant-pos-packages/schemas/subcategory";
import { updateUserBodySchema } from "restaurant-pos-packages/schemas/user";
import {
  addInventoryCountBodySchema,
  createInventoryBodySchema,
  updateInventoryCountBodySchema,
} from "../../src/schemas/inventories.ts";
import {
  configurationSetupBodySchema,
  createPrinterBodySchema,
  updatePrinterBodySchema,
} from "../../src/schemas/printers.ts";

type BodySchema = {
  shape: Record<string, unknown>;
  safeParse: (data: unknown) => { success: boolean };
};

/** Bodies that must refuse a client paymentId. Add a new body DTO here. */
const bodiesThatRejectPaymentId: Record<string, BodySchema> = {
  signupBodySchema,
  loginBodySchema,
  googleAuthBodySchema,
  requestEmailConfirmationBodySchema,
  requestPasswordResetBodySchema,
  confirmEmailBodySchema,
  resetPasswordBodySchema,
  confirmEmailChangeBodySchema,
  requestEmailChangeBodySchema,
  changePasswordBodySchema,
  setModeBodySchema,
  createBusinessBodySchema,
  updateBusinessBodySchema,
  updateCompanyBodySchema,
  createBusinessGoodBodySchema,
  updateBusinessGoodBodySchema,
  updateMonthlyBusinessReportBodySchema,
  captureCustomerReceiptEmailBodySchema,
  forwardCustomerDocumentBodySchema,
  calculateUsersReportBodySchema,
  createEmployeeBodySchema,
  hireEmployeeFormSchema,
  patchEmployeeBodySchema,
  createDraftOrderBodySchema,
  editDraftOrderBodySchema,
  sendBatchBodySchema,
  advanceFulfilmentBodySchema,
  applyManualDiscountBodySchema,
  voidOrInvitationBodySchema,
  recordPaymentBodySchema,
  createPromotionBodySchema,
  updatePromotionBodySchema,
  createPurchaseBodySchema,
  updatePurchaseBodySchema,
  addPurchaseItemBodySchema,
  deletePurchaseItemBodySchema,
  editPurchaseItemBodySchema,
  createRatingBodySchema,
  createReservationBodySchema,
  updateReservationBodySchema,
  createDeliveryOrderBodySchema,
  createSalesInstanceBodySchema,
  createSelfOrderBodySchema,
  updateSalesInstanceBodySchema,
  transferSalesPointBodySchema,
  openSelfOrderingTableBodySchema,
  patchStaffTabBodySchema,
  createSalesPointBodySchema,
  updateSalesPointBodySchema,
  createScheduleBodySchema,
  updateScheduleBodySchema,
  addEmployeeBodySchema,
  updateEmployeeBodySchema,
  deleteEmployeeBodySchema,
  createSupplierBodySchema,
  updateSupplierBodySchema,
  createSupplierGoodBodySchema,
  updateSupplierGoodBodySchema,
  createSubcategoryBodySchema,
  updateSubcategoryBodySchema,
  createChoiceGroupBodySchema,
  updateChoiceGroupBodySchema,
  updateUserBodySchema,
  createInventoryBodySchema,
  addInventoryCountBodySchema,
  updateInventoryCountBodySchema,
  createPrinterBodySchema,
  updatePrinterBodySchema,
  configurationSetupBodySchema,
};

describe("paymentId rejection", () => {
  it.each(Object.entries(bodiesThatRejectPaymentId))(
    "%s rejects a client paymentId",
    (name, schema) => {
      expect(Object.keys(schema.shape), name).not.toContain("paymentId");
      expect(schema.safeParse({ paymentId: "pay-1" }).success, name).toBe(
        false,
      );
    },
  );
});
