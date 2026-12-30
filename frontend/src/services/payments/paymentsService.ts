/**
 * Settlement payment recording from the POS pay screen.
 *
 * `POST /api/v1/payments` records one cash or card part-payment against the
 * tab's bill through the existing payments route; the server owns the
 * method/tip/tender validations, the outstanding-balance guard, and the
 * responsible-only close. Each Pay payload goes through the shared keyed
 * attempt helper so a retry replays the first outcome instead of recording a
 * second payment. A successful write invalidates the tab's orders and bill
 * reads plus the POS point list, so a covered bill leaves the open-tab list at
 * once.
 */
import { useMutation } from "@tanstack/react-query";
import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";
import type { RecordPaymentBody } from "restaurant-pos-packages/schemas/payment";

import { http } from "../http";
import {
  attemptPayloadSignature,
  runKeyedAttempt,
} from "../idempotencyKey";
import { queryKeys } from "../queryKeys";
import { useInvalidateOnSuccess } from "../useInvalidateOnSuccess";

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

export type PaymentPartInput = Omit<RecordPaymentBody, "salesInstanceId">;

export async function recordPayment(
  input: RecordPaymentBody,
): Promise<RecordPaymentResult> {
  return runKeyedAttempt(
    `recordPayment:${attemptPayloadSignature(input)}`,
    "paymentRecord",
    async (headers) => {
      const { data } = await http.post<RecordPaymentResult>(
        "/api/v1/payments",
        input,
        { headers },
      );
      return data;
    },
  );
}

export function useRecordPaymentMutation(
  businessId: string,
  salesInstanceId: string,
) {
  return useMutation({
    mutationFn: (payment: PaymentPartInput) =>
      recordPayment({ ...payment, salesInstanceId }),
    onSuccess: useInvalidateOnSuccess(
      queryKeys.salesInstances.detail(salesInstanceId),
      queryKeys.salesInstances.billDocument(salesInstanceId),
      queryKeys.salesInstances.receiptDocument(salesInstanceId),
      queryKeys.orders.bySalesInstance(salesInstanceId),
      queryKeys.salesPoints.pos(businessId),
    ),
  });
}
