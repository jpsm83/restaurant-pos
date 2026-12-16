/**
 * Payments DTOs — the request body for recording a settlement on a staff tab.
 *
 * Strict (unknown keys rejected) and client-settable only: the Business, the
 * employee who took the payment, the capacity, the settled status and the
 * moment taken are server-owned and never appear in a DTO, so a client that
 * sends them gets a `400`. The method type/branch pairing and the staff-tab
 * cash rule stay in the route as named post-parse checks.
 */
import { z } from "zod";

import {
  creditCardEnums,
  recordablePaymentMethodTypesEnums,
} from "../enums.ts";
import { coercedNumberSchema, objectIdSchema } from "./primitives.ts";

/**
 * Payment method types recordable in stage 1, re-exported from the shared
 * enum so the catalogue has one owner.
 */
export const paymentMethodTypeValues = recordablePaymentMethodTypesEnums;

export type PaymentMethodType = (typeof paymentMethodTypeValues)[number];

/** Card network branches recordable in stage 1. */
export const cardMethodBranchValues = creditCardEnums;

export const methodBranchValues = [
  "Cash",
  ...creditCardEnums,
] as const;

const paymentMethodTypeSchema = z.enum(
  paymentMethodTypeValues,
  "Invalid payment method type",
);

const methodBranchSchema = z.enum(
  methodBranchValues,
  "Invalid method branch",
);

/** A positive payment amount in the business currency. */
const paymentAmountSchema = coercedNumberSchema.positive(
  "Amount must be greater than 0",
);

/**
 * Body for `POST /payments` — record a settlement payment against a staff
 * tab's bill.
 */
export const recordPaymentBodySchema = z.strictObject({
  salesInstanceId: objectIdSchema,
  paymentMethodType: paymentMethodTypeSchema,
  methodBranch: methodBranchSchema,
  amount: paymentAmountSchema,
});

export type RecordPaymentBody = z.infer<typeof recordPaymentBodySchema>;
