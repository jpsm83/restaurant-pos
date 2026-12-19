/**
 * POS tab-workspace orders service.
 *
 * Draft lifecycle on an open tab: `GET /api/v1/orders/salesInstance/:id`
 * lists the tab's orders (a tab with none reads as an empty list, not an
 * error), `POST /api/v1/orders` creates a draft, `PATCH .../orders/:id`
 * edits one, `DELETE .../orders/:id` removes a draft, and
 * `POST /api/v1/batches` sends a chosen set of drafts as one batch. Writes
 * invalidate the tab's orders and sales-instance reads.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CreateDraftOrderBody,
  EditDraftOrderBody,
} from "restaurant-pos-packages/schemas/orders";

import { http } from "../http";
import { queryKeys } from "../queryKeys";
import { toServiceRequestError } from "../serviceErrors";

/** A good as populated on order reads, or a bare id on write responses. */
export interface PosOrderGoodRef {
  _id?: string;
  id?: string;
  name?: string;
  sellingPrice?: number;
}

export interface PosOrderView {
  _id: string;
  orderStatus?: string;
  billingStatus?: string;
  orderGrossPrice: number;
  orderNetPrice: number;
  orderCostPrice?: number;
  businessGoodId: string | PosOrderGoodRef;
  addOns?: Array<string | PosOrderGoodRef>;
  choiceSelections?: Array<{
    choiceGroupId: string | PosOrderGoodRef;
    choiceLabel: string;
  }>;
  comments?: string;
  promotionApplyed?: string;
  allergens?: string[];
  batchId?: string | { _id: string; identificationCode?: string };
}

export interface PosBatchView {
  _id?: string;
  identificationCode: string;
  salesInstanceId?: string;
  sentAt?: string;
}

export interface SendBatchResult {
  batch: PosBatchView;
  orders: PosOrderView[];
}

export async function fetchTabOrders(
  salesInstanceId: string,
  signal?: AbortSignal,
): Promise<PosOrderView[]> {
  try {
    const { data } = await http.get<PosOrderView[]>(
      `/api/v1/orders/salesInstance/${salesInstanceId}`,
      { signal },
    );
    return data;
  } catch (error) {
    // The orders read answers 404 for a tab with no orders yet.
    const failure = toServiceRequestError(error, "tabOrdersFetch");
    if (failure.status === 404) return [];
    throw failure;
  }
}

export function useTabOrdersQuery(
  salesInstanceId: string | undefined,
  options: { enabled?: boolean } = {},
) {
  const enabled = (options.enabled ?? true) && Boolean(salesInstanceId);
  return useQuery({
    queryKey: salesInstanceId
      ? queryKeys.orders.bySalesInstance(salesInstanceId)
      : queryKeys.orders.bySalesInstancePending(),
    queryFn: ({ signal }) => fetchTabOrders(salesInstanceId as string, signal),
    enabled,
  });
}

export async function createDraftOrder(
  input: CreateDraftOrderBody,
): Promise<PosOrderView> {
  try {
    const { data } = await http.post<PosOrderView>("/api/v1/orders", input);
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "draftOrderCreate");
  }
}

export async function editDraftOrder(
  orderId: string,
  input: EditDraftOrderBody,
): Promise<PosOrderView> {
  try {
    const { data } = await http.patch<PosOrderView>(
      `/api/v1/orders/${orderId}`,
      input,
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "draftOrderEdit");
  }
}

export async function removeDraftOrder(orderId: string): Promise<void> {
  try {
    await http.delete(`/api/v1/orders/${orderId}`);
  } catch (error) {
    throw toServiceRequestError(error, "draftOrderRemove");
  }
}

export async function sendBatch(orderIds: string[]): Promise<SendBatchResult> {
  try {
    const { data } = await http.post<SendBatchResult>("/api/v1/batches", {
      orderIds,
    });
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "batchSend");
  }
}

/** Invalidate both workspace reads after a draft or batch write. */
function useInvalidateWorkspace(salesInstanceId: string): () => void {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({
      queryKey: queryKeys.orders.bySalesInstance(salesInstanceId),
    });
    void queryClient.invalidateQueries({
      queryKey: queryKeys.salesInstances.detail(salesInstanceId),
    });
  };
}

export function useCreateDraftOrderMutation(salesInstanceId: string) {
  return useMutation({
    mutationFn: (input: CreateDraftOrderBody) => createDraftOrder(input),
    onSuccess: useInvalidateWorkspace(salesInstanceId),
  });
}

export function useEditDraftOrderMutation(salesInstanceId: string) {
  return useMutation({
    mutationFn: (input: { orderId: string; body: EditDraftOrderBody }) =>
      editDraftOrder(input.orderId, input.body),
    onSuccess: useInvalidateWorkspace(salesInstanceId),
  });
}

export function useRemoveDraftOrderMutation(salesInstanceId: string) {
  return useMutation({
    mutationFn: (orderId: string) => removeDraftOrder(orderId),
    onSuccess: useInvalidateWorkspace(salesInstanceId),
  });
}

export function useSendBatchMutation(salesInstanceId: string) {
  return useMutation({
    mutationFn: (orderIds: string[]) => sendBatch(orderIds),
    onSuccess: useInvalidateWorkspace(salesInstanceId),
  });
}
