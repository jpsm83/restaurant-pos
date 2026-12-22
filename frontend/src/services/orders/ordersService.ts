/**
 * POS tab-workspace orders service.
 *
 * Draft lifecycle on an open tab: `GET /api/v1/orders/salesInstance/:id`
 * lists the tab's orders (a tab with none reads as an empty list, not an
 * error), `POST /api/v1/orders` creates a draft, `PATCH .../orders/:id`
 * edits one, `DELETE .../orders/:id` removes a draft, and
 * `POST /api/v1/batches` sends a chosen set of drafts as one batch; each Send
 * attempt carries one `Idempotency-Key` reused across retries.
 * Manager corrections on a sent line: `PATCH .../orders/:id/void` and
 * `.../invitation` flag the line uncharged with an operational reason,
 * and `DELETE .../orders/:id` cancels a sent line (stock restored,
 * line erased) as distinct from removing a draft. A percentage manual
 * discount is `PATCH .../orders/:id/manual-discount` with its reason.
 * Writes invalidate the tab's orders, sales-instance detail, and bill/receipt
 * document reads.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import type { BillingStatus, OrderStatus } from "restaurant-pos-packages/enums";
import type {
  ApplyManualDiscountBody,
  CreateDraftOrderBody,
  EditDraftOrderBody,
  VoidOrInvitationBody,
} from "restaurant-pos-packages/schemas/orders";

import { http } from "../http";
import {
  IDEMPOTENCY_IN_PROGRESS_PROBLEM_SLUG,
  IDEMPOTENCY_KEY_HEADER,
  createIdempotencyKey,
} from "../idempotencyKey";
import { queryKeys } from "../queryKeys";
import {
  toServiceRequestError,
  type ServiceRequestError,
} from "../serviceErrors";
import { useInvalidateOnSuccess } from "../useInvalidateOnSuccess";

/** A good as populated on order reads, or a bare id on write responses. */
export interface PosOrderGoodRef {
  _id?: string;
  id?: string;
  name?: string;
  sellingPrice?: number;
}

export interface PosOrderView {
  _id: string;
  orderStatus?: OrderStatus;
  /**
   * Payment state of a sent line. Billing reasons are deliberately absent:
   * the bill view flags Void/Invitation lines as uncharged but never shows
   * the staff-only reason code or note.
   */
  billingStatus?: BillingStatus;
  discountPercentage?: number;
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

async function voidOrInviteSentOrder(
  orderId: string,
  path: "void" | "invitation",
  operation: "orderVoid" | "orderInvitation",
  input: VoidOrInvitationBody,
): Promise<void> {
  try {
    await http.patch(`/api/v1/orders/${orderId}/${path}`, input);
  } catch (error) {
    throw toServiceRequestError(error, operation);
  }
}

export async function voidSentOrder(
  orderId: string,
  input: VoidOrInvitationBody,
): Promise<void> {
  return voidOrInviteSentOrder(orderId, "void", "orderVoid", input);
}

export async function inviteSentOrder(
  orderId: string,
  input: VoidOrInvitationBody,
): Promise<void> {
  return voidOrInviteSentOrder(orderId, "invitation", "orderInvitation", input);
}

export async function applyManualDiscount(
  orderId: string,
  input: ApplyManualDiscountBody,
): Promise<void> {
  try {
    await http.patch(`/api/v1/orders/${orderId}/manual-discount`, input);
  } catch (error) {
    throw toServiceRequestError(error, "manualDiscount");
  }
}

export async function cancelSentOrder(orderId: string): Promise<void> {
  try {
    await http.delete(`/api/v1/orders/${orderId}`);
  } catch (error) {
    throw toServiceRequestError(error, "sentOrderCancel");
  }
}

/** Keys still open for a retry, keyed by the Send payload signature. */
const sendAttemptKeys = new Map<string, string>();

function shouldKeepSendAttemptKey(error: ServiceRequestError): boolean {
  if (error.status === undefined) return true;
  return (
    error.status === 409 &&
    error.problemType?.endsWith(`/${IDEMPOTENCY_IN_PROGRESS_PROBLEM_SLUG}`) ===
      true
  );
}

export async function sendBatch(orderIds: string[]): Promise<SendBatchResult> {
  const signature = JSON.stringify(orderIds);
  let idempotencyKey = sendAttemptKeys.get(signature);
  if (!idempotencyKey) {
    idempotencyKey = createIdempotencyKey();
    sendAttemptKeys.set(signature, idempotencyKey);
  }

  try {
    const { data } = await http.post<SendBatchResult>(
      "/api/v1/batches",
      { orderIds },
      { headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey } },
    );
    sendAttemptKeys.delete(signature);
    return data;
  } catch (error) {
    const failure = toServiceRequestError(error, "batchSend");
    // A completed server answer settles the attempt; a transport drop or
    // in-flight duplicate leaves the key open for the retry.
    if (!shouldKeepSendAttemptKey(failure)) {
      sendAttemptKeys.delete(signature);
    }
    throw failure;
  }
}

/** Invalidate the workspace reads after any draft, batch, or correction write. */
function useWorkspaceInvalidator(salesInstanceId: string): () => void {
  return useInvalidateOnSuccess(
    queryKeys.orders.bySalesInstance(salesInstanceId),
    queryKeys.salesInstances.detail(salesInstanceId),
    queryKeys.salesInstances.billDocument(salesInstanceId),
    queryKeys.salesInstances.receiptDocument(salesInstanceId),
  );
}

/** One workspace write hook shape: run the service call, refresh both reads. */
function useWorkspaceMutation<TData, TInput>(
  salesInstanceId: string,
  mutationFn: (input: TInput) => Promise<TData>,
) {
  return useMutation({
    mutationFn,
    onSuccess: useWorkspaceInvalidator(salesInstanceId),
  });
}

export function useCreateDraftOrderMutation(salesInstanceId: string) {
  return useWorkspaceMutation(salesInstanceId, (input: CreateDraftOrderBody) =>
    createDraftOrder(input),
  );
}

export function useEditDraftOrderMutation(salesInstanceId: string) {
  return useWorkspaceMutation(
    salesInstanceId,
    (input: { orderId: string; body: EditDraftOrderBody }) =>
      editDraftOrder(input.orderId, input.body),
  );
}

export function useRemoveDraftOrderMutation(salesInstanceId: string) {
  return useWorkspaceMutation(salesInstanceId, (orderId: string) =>
    removeDraftOrder(orderId),
  );
}

export function useVoidSentOrderMutation(salesInstanceId: string) {
  return useWorkspaceMutation(
    salesInstanceId,
    (input: { orderId: string; body: VoidOrInvitationBody }) =>
      voidSentOrder(input.orderId, input.body),
  );
}

export function useInviteSentOrderMutation(salesInstanceId: string) {
  return useWorkspaceMutation(
    salesInstanceId,
    (input: { orderId: string; body: VoidOrInvitationBody }) =>
      inviteSentOrder(input.orderId, input.body),
  );
}

export function useApplyManualDiscountMutation(salesInstanceId: string) {
  return useWorkspaceMutation(
    salesInstanceId,
    (input: { orderId: string; body: ApplyManualDiscountBody }) =>
      applyManualDiscount(input.orderId, input.body),
  );
}

export function useCancelSentOrderMutation(salesInstanceId: string) {
  return useWorkspaceMutation(salesInstanceId, (orderId: string) =>
    cancelSentOrder(orderId),
  );
}

export function useSendBatchMutation(salesInstanceId: string) {
  return useWorkspaceMutation(salesInstanceId, (orderIds: string[]) =>
    sendBatch(orderIds),
  );
}
