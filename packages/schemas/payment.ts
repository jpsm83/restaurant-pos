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
  paymentSurplusDispositionEnums,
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

/** A tip amount cannot be negative; zero is the same as no tip. */
const tipAmountSchema = coercedNumberSchema.nonnegative(
  "Tip amount cannot be negative",
);

/** A tip percentage (10 = 10% of the payment amount). */
const tipPercentageSchema = coercedNumberSchema.nonnegative(
  "Tip percentage cannot be negative",
);

/**
 * Body for `POST /payments` — record a settlement payment against a staff
 * tab's bill. The tip, when present, is either a fixed `tipAmount` or a
 * `tipPercentage` of `amount`, never both. `tenderedAmount` is what the
 * guest actually handed over or was charged; any surplus over
 * `amount + tip` follows `surplusDisposition`: returned as change (the
 * default), recorded as tip (digital methods only), or kept by the
 * employee off-record (cash only). Those pairings stay in the domain as
 * named post-parse checks, like the method pairing.
 */
export const recordPaymentBodySchema = z
  .strictObject({
    salesInstanceId: objectIdSchema,
    paymentMethodType: paymentMethodTypeSchema,
    methodBranch: methodBranchSchema,
    amount: paymentAmountSchema,
    tipAmount: tipAmountSchema.optional(),
    tipPercentage: tipPercentageSchema.optional(),
    tenderedAmount: paymentAmountSchema.optional(),
    surplusDisposition: z
      .enum(paymentSurplusDispositionEnums, "Invalid surplus disposition")
      .optional(),
  })
  .refine(
    (body) => !(body.tipAmount !== undefined && body.tipPercentage !== undefined),
    "Provide either a tip amount or a tip percentage, not both",
  );

export type RecordPaymentBody = z.infer<typeof recordPaymentBodySchema>;
