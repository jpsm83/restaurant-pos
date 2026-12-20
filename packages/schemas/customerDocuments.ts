/**
 * Customer document DTOs — strict, client-settable fields only.
 *
 * Capturing a customer receipt email neither picks an account nor carries
 * numbering, snapshot, or match fields; those are server-owned and rejected
 * as unknown keys.
 */
import { z } from "zod";
import { documentKindEnums } from "../enums.ts";
import { coercedIntSchema, emailSchema, objectIdSchema } from "./primitives.ts";

export const captureCustomerReceiptEmailBodySchema = z.strictObject({
  email: emailSchema.nullable(),
});

export type CaptureCustomerReceiptEmailBody = z.infer<
  typeof captureCustomerReceiptEmailBodySchema
>;

export const forwardCustomerDocumentBodySchema = z.strictObject({
  kind: z.enum(documentKindEnums),
  email: emailSchema,
});

export type ForwardCustomerDocumentBody = z.infer<
  typeof forwardCustomerDocumentBodySchema
>;

export const customerDocumentVersionParamsSchema = z.strictObject({
  salesInstanceId: objectIdSchema,
  kind: z.enum(documentKindEnums),
  number: coercedIntSchema.positive("Document number must be positive!"),
});

export type CustomerDocumentVersionParams = z.infer<
  typeof customerDocumentVersionParamsSchema
>;
