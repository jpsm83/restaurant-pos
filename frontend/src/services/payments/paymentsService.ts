/**
 * Settlement payment recording from the POS pay screen.
 *
 * `POST /api/v1/payments` records one cash or card part-payment against the
 * tab's bill through the existing payments route; the server owns the
 * method/tip/tender validations, the outstanding-balance guard, and the
 * responsible-only close. Each Pay attempt carries its own `Idempotency-Key`
 * so a retry replays the first outcome instead of recording a second payment.
 * A successful write invalidates the tab's orders and bill reads plus the POS
 * point list, so a covered bill leaves the open-tab list at once.
 */
import { useMutation } from "@tanstack/react-query";
import type { RecordPaymentBody } from "restaurant-pos-packages/schemas/payment";

import { http } from "../http";
import { queryKeys } from "../queryKeys";
import { toServiceRequestError } from "../serviceErrors";
import { useInvalidateOnSuccess } from "../useInvalidateOnSuccess";

import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";

export interface RecordPaymentResult {
  changeAmount: number;
  keptAmount: number;
  outstandingBalance: number;
  salesInstanceClosed: boolean;
  /** The recorded payment; its tip covers explicit and surplus-as-tip. */
  payment?: { tipAmount?: number };
  /** The original issued receipt, present only when this payment closed the tab. */
  receipt?: ICustomerReceipt;
}

/** Mints the key that identifies one staff Pay attempt. */
export function createPaymentAttemptKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `pay-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export async function recordPayment(
  input: RecordPaymentBody,
  idempotencyKey: string,
): Promise<RecordPaymentResult> {
  try {
    const { data } = await http.post<RecordPaymentResult>(
      "/api/v1/payments",
      input,
      { headers: { "Idempotency-Key": idempotencyKey } },
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "paymentRecord");
  }
}

export function useRecordPaymentMutation(
  businessId: string,
  salesInstanceId: string,
) {
  return useMutation({
    mutationFn: ({
      idempotencyKey,
      ...input
    }: Omit<RecordPaymentBody, "salesInstanceId"> & {
      idempotencyKey: string;
    }) => recordPayment({ ...input, salesInstanceId }, idempotencyKey),
    onSuccess: useInvalidateOnSuccess(
      queryKeys.salesInstances.detail(salesInstanceId),
      queryKeys.salesInstances.billDocument(salesInstanceId),
      queryKeys.salesInstances.receiptDocument(salesInstanceId),
      queryKeys.orders.bySalesInstance(salesInstanceId),
      queryKeys.salesPoints.pos(businessId),
    ),
  });
}
