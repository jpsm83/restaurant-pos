/**
 * Staff-tab open and workspace read from Service → POS.
 *
 * `POST /api/v1/salesInstances` opens a tab on a served point. The server
 * stores the opener as the responsible employee. `GET .../:id` reads one
 * tab for its workspace: the daily reference draft creation needs, its
 * status, and its bill — sent batches with identification codes, recorded
 * payments, and the owed/settled/outstanding balances. The pay screen's
 * bill lifecycle acts live here too: request-bill (any employee) and the
 * zero-owed close (the responsible employee, no payment created).
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import type { RecordablePaymentMethodType } from "restaurant-pos-packages/enums";
import type { SalesInstanceStatus } from "restaurant-pos-packages/schemas/salesInstances";

import { http } from "../http";
import { queryKeys } from "../queryKeys";
import type { PosOrderView } from "../orders/ordersService";
import { toServiceRequestError } from "../serviceErrors";
import { useInvalidateOnSuccess } from "../useInvalidateOnSuccess";

export interface OpenStaffTabInput {
  businessId: string;
  salesPointId: string;
  guests: number;
  clientName?: string;
}

export async function openStaffTab(input: OpenStaffTabInput): Promise<void> {
  const { businessId, salesPointId, guests, clientName } = input;
  try {
    await http.post("/api/v1/salesInstances", {
      businessId,
      salesPointId,
      guests,
      ...(clientName ? { clientName } : {}),
    });
  } catch (error) {
    throw toServiceRequestError(error, "staffTabsOpen");
  }
}

export function useOpenStaffTabMutation(businessId: string) {
  return useMutation({
    mutationFn: (input: Omit<OpenStaffTabInput, "businessId">) =>
      openStaffTab({ ...input, businessId }),
    onSuccess: useInvalidateOnSuccess(queryKeys.salesPoints.pos(businessId)),
  });
}

export interface PosTabBatchView {
  identificationCode: string;
  orders: PosOrderView[];
}

/**
 * One recorded settlement payment on the tab's bill, as the sitting read
 * returns it. Recorded payments carry only the recordable Cash/Card types,
 * so the bill view can localize every method label.
 */
export interface PosPaymentView {
  _id?: string;
  paymentMethodType: RecordablePaymentMethodType;
  methodBranch?: string;
  amount: number;
  tipAmount?: number;
}

export interface PosTabView {
  _id?: string;
  dailyReferenceNumber?: number;
  salesInstanceStatus?: SalesInstanceStatus;
  guests?: number;
  clientName?: string;
  salesPointId?: string | { salesPointName?: string };
  /** The tab's responsible employee, populated on the sitting read. */
  responsibleByUserId?: string | { _id?: string; id?: string };
  batches?: PosTabBatchView[];
  payments?: PosPaymentView[];
  outstandingBalance?: number;
}

export async function requestBill(salesInstanceId: string): Promise<void> {
  try {
    await http.post(`/api/v1/salesInstances/${salesInstanceId}/requestBill`, {});
  } catch (error) {
    throw toServiceRequestError(error, "billRequest");
  }
}

export function useRequestBillMutation(salesInstanceId: string) {
  return useMutation({
    mutationFn: () => requestBill(salesInstanceId),
    onSuccess: useInvalidateOnSuccess(
      queryKeys.salesInstances.detail(salesInstanceId),
    ),
  });
}

export async function closeZeroOwedBill(
  salesInstanceId: string,
): Promise<void> {
  try {
    await http.post(
      `/api/v1/salesInstances/${salesInstanceId}/closeZeroOwedBill`,
      {},
    );
  } catch (error) {
    throw toServiceRequestError(error, "zeroOwedClose");
  }
}

export function useCloseZeroOwedBillMutation(
  businessId: string,
  salesInstanceId: string,
) {
  return useMutation({
    mutationFn: () => closeZeroOwedBill(salesInstanceId),
    onSuccess: useInvalidateOnSuccess(
      queryKeys.salesInstances.detail(salesInstanceId),
      queryKeys.salesPoints.pos(businessId),
    ),
  });
}

export async function fetchPosTab(
  salesInstanceId: string,
  signal?: AbortSignal,
): Promise<PosTabView> {
  try {
    const { data } = await http.get<PosTabView>(
      `/api/v1/salesInstances/${salesInstanceId}`,
      { signal },
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "salesInstanceFetch");
  }
}

export function usePosTabQuery(
  salesInstanceId: string | undefined,
  options: { enabled?: boolean } = {},
) {
  const enabled = (options.enabled ?? true) && Boolean(salesInstanceId);
  return useQuery({
    queryKey: salesInstanceId
      ? queryKeys.salesInstances.detail(salesInstanceId)
      : queryKeys.salesInstances.detailPending(),
    queryFn: ({ signal }) => fetchPosTab(salesInstanceId as string, signal),
    enabled,
  });
}
