/**
 * Staff-tab open and workspace read from Service → POS.
 *
 * `POST /api/v1/salesInstances` opens a tab on a served point. The server
 * stores the opener as the responsible employee. `GET .../:id` reads one
 * tab for its workspace: the daily reference draft creation needs, its
 * status, and its bill — sent batches with identification codes, recorded
 * payments, and the owed/settled/outstanding balances. The pay screen's
 * bill lifecycle acts live here too: request-bill (any employee), the
 * customer bill document read, and the zero-owed close (the responsible
 * employee, no payment created). So does the receiver-pull transfer into a
 * tab and the reads a pull needs.
 */
import {
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  creditCardEnums,
  type DocumentKind,
  type RecordablePaymentMethodType,
} from "restaurant-pos-packages/enums";
import type { ForwardCustomerDocumentBody } from "restaurant-pos-packages/schemas/customerDocuments";
import type {
  SalesInstanceStatus,
  TransferOrdersBody,
} from "restaurant-pos-packages/schemas/salesInstances";
import type { ICustomerBill } from "restaurant-pos-packages/interfaces/ICustomerBill";
import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";

import { http } from "../http";
import {
  IDEMPOTENCY_KEY_HEADER,
  createIdempotencyKey,
  shouldKeepIdempotencyKey,
} from "../idempotencyKey";
import { queryKeys } from "../queryKeys";
import type { PosOrderView } from "../orders/ordersService";
import {
  toServiceRequestError,
  type ServiceOperation,
} from "../serviceErrors";
import { useInvalidateOnSuccess } from "../useInvalidateOnSuccess";

/** The one keyed staff-tab attempt still open for a same-act retry. */
let activeStaffTabAttempt: { signature: string; key: string } | null = null;

async function keyedStaffTabWrite<T>(
  signature: string,
  operation: ServiceOperation,
  run: (headers: Record<string, string>) => Promise<T>,
): Promise<T> {
  if (!activeStaffTabAttempt || activeStaffTabAttempt.signature !== signature) {
    activeStaffTabAttempt = { signature, key: createIdempotencyKey() };
  }
  const attempt = activeStaffTabAttempt;
  try {
    const result = await run({ [IDEMPOTENCY_KEY_HEADER]: attempt.key });
    if (activeStaffTabAttempt === attempt) activeStaffTabAttempt = null;
    return result;
  } catch (error) {
    const failure = toServiceRequestError(error, operation);
    // A completed server answer settles this attempt; a transport failure
    // or in-flight duplicate leaves its key open for the retry.
    if (
      activeStaffTabAttempt === attempt &&
      !shouldKeepIdempotencyKey(failure)
    ) {
      activeStaffTabAttempt = null;
    }
    throw failure;
  }
}

export interface OpenStaffTabInput {
  businessId: string;
  salesPointId: string;
  guests: number;
  clientName?: string;
}

export async function openStaffTab(input: OpenStaffTabInput): Promise<void> {
  const { businessId, salesPointId, guests, clientName } = input;
  const payload = {
    businessId,
    salesPointId,
    guests,
    ...(clientName ? { clientName } : {}),
  };
  await keyedStaffTabWrite(
    `openStaffTab:${JSON.stringify(payload)}`,
    "staffTabsOpen",
    async (headers) => {
      await http.post("/api/v1/salesInstances", payload, { headers });
    },
  );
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
  /** "Cash" on cash payments, otherwise the card brand. */
  methodBranch?: RecordablePaymentMethodType | (typeof creditCardEnums)[number];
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
  /** Active bill number once the bill has been requested. */
  billNumber?: number;
  billRequestedAt?: string;
  /** Active receipt number once the tab has fully settled. */
  receiptNumber?: number;
  receiptIssuedAt?: string;
  batches?: PosTabBatchView[];
  payments?: PosPaymentView[];
  outstandingBalance?: number;
}

export interface RequestBillResult {
  salesInstanceId: string;
  salesInstanceStatus: SalesInstanceStatus;
  bill: ICustomerBill;
}

export async function requestBill(
  salesInstanceId: string,
): Promise<RequestBillResult> {
  return keyedStaffTabWrite(
    `requestBill:${salesInstanceId}`,
    "billRequest",
    async (headers) => {
      const { data } = await http.post<RequestBillResult>(
        `/api/v1/salesInstances/${salesInstanceId}/requestBill`,
        {},
        { headers },
      );
      return data;
    },
  );
}

export function useRequestBillMutation(salesInstanceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => requestBill(salesInstanceId),
    onSuccess: (result) => {
      // The creation response is the only original presentation; seed the
      // document read with it so the first display shows the original while
      // the tab read picks up its bill number.
      queryClient.setQueryData(
        queryKeys.salesInstances.billDocument(salesInstanceId),
        result.bill,
      );
      void queryClient.invalidateQueries({
        queryKey: queryKeys.salesInstances.detail(salesInstanceId),
      });
    },
  });
}

export async function fetchBillDocument(
  salesInstanceId: string,
  signal?: AbortSignal,
): Promise<ICustomerBill> {
  try {
    const { data } = await http.get<ICustomerBill>(
      `/api/v1/salesInstances/${salesInstanceId}/bill`,
      { signal },
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "billDocumentFetch");
  }
}

export function useBillDocumentQuery(
  salesInstanceId: string,
  enabled: boolean,
) {
  return useQuery({
    queryKey: queryKeys.salesInstances.billDocument(salesInstanceId),
    queryFn: ({ signal }) => fetchBillDocument(salesInstanceId, signal),
    enabled,
    // A fresh seed from the request response is the original presentation;
    // explicit invalidations after bill changes still force a reprint read.
    staleTime: 30_000,
  });
}

export interface CaptureCustomerReceiptEmailResult {
  salesInstanceId: string;
  customerReceiptEmail: string | null;
}

export async function captureCustomerReceiptEmail(
  salesInstanceId: string,
  email: string | null,
): Promise<CaptureCustomerReceiptEmailResult> {
  try {
    const { data } = await http.put<CaptureCustomerReceiptEmailResult>(
      `/api/v1/salesInstances/${salesInstanceId}/customerReceiptEmail`,
      { email },
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "customerReceiptEmail");
  }
}

export function useCaptureCustomerReceiptEmailMutation(
  salesInstanceId: string,
) {
  return useMutation({
    mutationFn: (email: string | null) =>
      captureCustomerReceiptEmail(salesInstanceId, email),
  });
}

export interface CloseZeroOwedBillResult {
  receipt?: ICustomerReceipt;
}

export async function closeZeroOwedBill(
  salesInstanceId: string,
): Promise<CloseZeroOwedBillResult> {
  return keyedStaffTabWrite(
    `closeZeroOwedBill:${salesInstanceId}`,
    "zeroOwedClose",
    async (headers) => {
      const { data } = await http.post<CloseZeroOwedBillResult>(
        `/api/v1/salesInstances/${salesInstanceId}/closeZeroOwedBill`,
        {},
        { headers },
      );
      return data;
    },
  );
}

export function useCloseZeroOwedBillMutation(
  businessId: string,
  salesInstanceId: string,
) {
  return useMutation({
    mutationFn: () => closeZeroOwedBill(salesInstanceId),
    onSuccess: useInvalidateOnSuccess(
      queryKeys.salesInstances.detail(salesInstanceId),
      queryKeys.salesInstances.billDocument(salesInstanceId),
      queryKeys.salesInstances.receiptDocument(salesInstanceId),
      queryKeys.salesPoints.pos(businessId),
    ),
  });
}

export async function fetchReceiptDocument(
  salesInstanceId: string,
  signal?: AbortSignal,
): Promise<ICustomerReceipt> {
  try {
    const { data } = await http.get<ICustomerReceipt>(
      `/api/v1/salesInstances/${salesInstanceId}/receipt`,
      { signal },
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "receiptDocumentFetch");
  }
}

export function useReceiptDocumentQuery(
  salesInstanceId: string,
  enabled: boolean,
) {
  return useQuery({
    queryKey: queryKeys.salesInstances.receiptDocument(salesInstanceId),
    queryFn: ({ signal }) => fetchReceiptDocument(salesInstanceId, signal),
    enabled,
  });
}

export interface ForwardCustomerDocumentResult {
  salesInstanceId: string;
  kind: DocumentKind;
  number: number;
  recipient: string;
}

export async function forwardCustomerDocument(
  salesInstanceId: string,
  input: ForwardCustomerDocumentBody,
): Promise<ForwardCustomerDocumentResult> {
  return keyedStaffTabWrite(
    `forwardCustomerDocument:${salesInstanceId}:${JSON.stringify(input)}`,
    "customerDocumentForward",
    async (headers) => {
      const { data } = await http.post<ForwardCustomerDocumentResult>(
        `/api/v1/salesInstances/${salesInstanceId}/forward`,
        input,
        { headers },
      );
      return data;
    },
  );
}

export function useForwardCustomerDocumentMutation(
  salesInstanceId: string,
) {
  return useMutation({
    mutationFn: (input: ForwardCustomerDocumentBody) =>
      forwardCustomerDocument(salesInstanceId, input),
  });
}

/** What a successful receiver-pull transfer reports back to the puller. */
export interface TransferOrdersResult {
  sourceSalesInstanceId: string;
  destinationSalesInstanceId: string;
  movedOrderCount: number;
  movedBatchCount: number;
  /** Full-contents pulls: Paid drafts left on the source tab. */
  skippedPaidDraftCount: number;
  /** Full-contents pulls: batches holding Paid lines left on the source tab. */
  skippedPaidBatchCount: number;
}

export async function transferOrders(
  destinationSalesInstanceId: string,
  input: TransferOrdersBody,
): Promise<TransferOrdersResult> {
  return keyedStaffTabWrite(
    `transferOrders:${destinationSalesInstanceId}:${JSON.stringify(input)}`,
    "transferOrders",
    async (headers) => {
      const { data } = await http.post<TransferOrdersResult>(
        `/api/v1/salesInstances/${destinationSalesInstanceId}/transferOrders`,
        input,
        { headers },
      );
      return data;
    },
  );
}

/**
 * Pull orders into the destination tab, then refresh both tabs' workspace
 * reads (bill and drafts) and the POS points list, so the moved lines land
 * on the destination bill without a page reload. The source tab only becomes
 * known with the call, so its keys are invalidated from the mutation input.
 */
export function useTransferOrdersMutation(
  businessId: string,
  destinationSalesInstanceId: string,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: TransferOrdersBody) =>
      transferOrders(destinationSalesInstanceId, input),
    onSuccess: (_result, input) => {
      for (const queryKey of [
        queryKeys.salesInstances.detail(destinationSalesInstanceId),
        queryKeys.salesInstances.billDocument(destinationSalesInstanceId),
        queryKeys.orders.bySalesInstance(destinationSalesInstanceId),
        queryKeys.salesInstances.detail(input.sourceSalesInstanceId),
        queryKeys.salesInstances.billDocument(input.sourceSalesInstanceId),
        queryKeys.orders.bySalesInstance(input.sourceSalesInstanceId),
        queryKeys.salesPoints.pos(businessId),
      ]) {
        void queryClient.invalidateQueries({ queryKey });
      }
    },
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
