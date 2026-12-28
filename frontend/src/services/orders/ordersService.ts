/**
 * POS tab-workspace orders service.
 *
 * Draft lifecycle on an open tab: `GET /api/v1/orders/salesInstance/:id`
 * lists the tab's orders (a tab with none reads as an empty list, not an
 * error), `POST /api/v1/orders` creates a draft, `PATCH .../orders/:id`
 * edits one, `DELETE .../orders/:id` removes a draft, and
 * `POST /api/v1/batches` sends a chosen set of drafts as one batch.
 * Manager corrections on a sent line: `PATCH .../orders/:id/void` and
 * `.../invitation` flag the line uncharged with an operational reason,
 * and `DELETE .../orders/:id` cancels a sent line (stock restored,
 * line erased) as distinct from removing a draft. A percentage manual
 * discount is `PATCH .../orders/:id/manual-discount` with its reason.
 * Every keyed write carries one `Idempotency-Key` per intentional act, reused
 * across retries until a settled outcome; a changed payload is a new act.
 * Draft edits stay natural repeats without a replay signature.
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
import { runKeyedAttempt } from "../idempotencyKey";
import { queryKeys } from "../queryKeys";
import { toServiceRequestError } from "../serviceErrors";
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

/** Key-order-independent payload signature for an intentional act. */
function payloadSignature(payload: unknown): string {
  const canonicalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value !== null && typeof value === "object") {
      const record = value as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(record)
          .sort()
          .map((key) => [key, canonicalize(record[key])]),
      );
    }
    return value;
  };
  return JSON.stringify(canonicalize(payload));
}

export async function createDraftOrder(
  input: CreateDraftOrderBody,
): Promise<PosOrderView> {
  return runKeyedAttempt(
    `createDraftOrder:${payloadSignature(input)}`,
    "draftOrderCreate",
    async (headers) => {
      const { data } = await http.post<PosOrderView>(
        "/api/v1/orders",
        input,
        { headers },
      );
      return data;
    },
  );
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
  await runKeyedAttempt(
    `removeDraftOrder:${orderId}`,
    "draftOrderRemove",
    async (headers) => {
      await http.delete(`/api/v1/orders/${orderId}`, { headers });
    },
  );
}

async function voidOrInviteSentOrder(
  orderId: string,
  path: "void" | "invitation",
  operation: "orderVoid" | "orderInvitation",
  input: VoidOrInvitationBody,
): Promise<void> {
  await runKeyedAttempt(
    `${operation}:${orderId}:${payloadSignature(input)}`,
    operation,
    async (headers) => {
      await http.patch(
        `/api/v1/orders/${orderId}/${path}`,
        input,
        { headers },
      );
    },
  );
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
  await runKeyedAttempt(
    `applyManualDiscount:${orderId}:${payloadSignature(input)}`,
    "manualDiscount",
    async (headers) => {
      await http.patch(
        `/api/v1/orders/${orderId}/manual-discount`,
        input,
        { headers },
      );
    },
  );
}

export async function cancelSentOrder(orderId: string): Promise<void> {
  await runKeyedAttempt(
    `cancelSentOrder:${orderId}`,
    "sentOrderCancel",
    async (headers) => {
      await http.delete(`/api/v1/orders/${orderId}`, { headers });
    },
  );
}

export async function sendBatch(orderIds: string[]): Promise<SendBatchResult> {
  return runKeyedAttempt(
    `sendBatch:${orderIds.join(",")}`,
    "batchSend",
    async (headers) => {
      const { data } = await http.post<SendBatchResult>(
        "/api/v1/batches",
        { orderIds },
        { headers },
      );
      return data;
    },
  );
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
