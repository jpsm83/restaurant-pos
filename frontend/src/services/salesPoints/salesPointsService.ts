/**
 * Venue served sales-points service.
 *
 * `GET /api/v1/business/:businessId/sales-points` lists active points for
 * Manage authoring. `POST` creates a served point (manager-or-above). Creates,
 * QR reissues, deletes, and reactivates replay with one `Idempotency-Key` per
 * intentional act; edits stay natural repeats.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import type {
  PosSalesPointView,
  SalesPointView,
} from "restaurant-pos-packages/interfaces/ISalesPoint";
import {
  createSalesPointBodySchema,
  type CreateSalesPointBody,
  type UpdateSalesPointBody,
} from "restaurant-pos-packages/schemas/salesPoints";
import { http } from "../http";
import {
  attemptPayloadSignature,
  runKeyedAttempt,
} from "../idempotencyKey";
import { queryKeys } from "../queryKeys";
import { toServiceRequestError } from "../serviceErrors";
import { useInvalidateOnSuccess } from "../useInvalidateOnSuccess";

export type { PosSalesPointView, SalesPointView };

function pointsUrl(businessId: string): string {
  return `/api/v1/business/${businessId}/sales-points`;
}

export async function fetchSalesPoints(
  businessId: string,
  options: { includeDeleted?: boolean } = {},
  signal?: AbortSignal,
): Promise<SalesPointView[]> {
  try {
    const { data } = await http.get<SalesPointView[]>(pointsUrl(businessId), {
      params: options.includeDeleted ? { includeDeleted: true } : undefined,
      signal,
    });
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "salesPointsFetch");
  }
}

export async function createSalesPoint(
  businessId: string,
  input: CreateSalesPointBody,
): Promise<SalesPointView> {
  const parsed = createSalesPointBodySchema.safeParse(input);
  const source = parsed.success ? parsed.data : input;
  const body = {
    salesPointName: source.salesPointName,
    salesPointType: source.salesPointType,
    selfOrdering: source.selfOrdering ?? false,
  };
  const signature = `createSalesPoint:${businessId}:${attemptPayloadSignature(body)}`;
  return runKeyedAttempt(signature, "salesPointsCreate", async (headers) => {
    const { data } = await http.post<SalesPointView>(
      pointsUrl(businessId),
      body,
      { headers },
    );
    return data;
  });
}

export async function updateSalesPoint(
  businessId: string,
  salesPointId: string,
  input: UpdateSalesPointBody,
): Promise<SalesPointView> {
  try {
    const { data } = await http.patch<SalesPointView>(
      `${pointsUrl(businessId)}/${salesPointId}`,
      input,
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "salesPointsUpdate");
  }
}

export async function reissueSalesPointQr(
  businessId: string,
  salesPointId: string,
): Promise<SalesPointView> {
  return runKeyedAttempt(
    `reissueSalesPointQr:${businessId}:${salesPointId}`,
    "salesPointsReissueQr",
    async (headers) => {
      const { data } = await http.post<SalesPointView>(
        `${pointsUrl(businessId)}/${salesPointId}/reissue-qr`,
        undefined,
        { headers },
      );
      return data;
    },
  );
}

export async function deleteSalesPoint(
  businessId: string,
  salesPointId: string,
): Promise<void> {
  await runKeyedAttempt(
    `deleteSalesPoint:${businessId}:${salesPointId}`,
    "salesPointsDelete",
    async (headers) => {
      await http.delete(`${pointsUrl(businessId)}/${salesPointId}`, {
        headers,
      });
    },
  );
}

export async function reactivateSalesPoint(
  businessId: string,
  salesPointId: string,
): Promise<SalesPointView> {
  return runKeyedAttempt(
    `reactivateSalesPoint:${businessId}:${salesPointId}`,
    "salesPointsReactivate",
    async (headers) => {
      const { data } = await http.post<SalesPointView>(
        `${pointsUrl(businessId)}/${salesPointId}/reactivate`,
        undefined,
        { headers },
      );
      return data;
    },
  );
}

export async function fetchPosSalesPoints(
  businessId: string,
  signal?: AbortSignal,
): Promise<PosSalesPointView[]> {
  try {
    const { data } = await http.get<PosSalesPointView[]>(
      `${pointsUrl(businessId)}/pos`,
      { signal },
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "salesPointsPosFetch");
  }
}

export function usePosSalesPointsQuery(
  businessId: string | undefined,
  options: { enabled?: boolean } = {},
) {
  const enabled = (options.enabled ?? true) && Boolean(businessId);

  return useQuery({
    queryKey: businessId
      ? queryKeys.salesPoints.pos(businessId)
      : queryKeys.salesPoints.posPending(),
    queryFn: ({ signal }) => fetchPosSalesPoints(businessId as string, signal),
    enabled,
  });
}

export function useSalesPointsQuery(
  businessId: string | undefined,
  options: { enabled?: boolean; includeDeleted?: boolean } = {},
) {
  const enabled = (options.enabled ?? true) && Boolean(businessId);
  const includeDeleted = options.includeDeleted ?? false;

  return useQuery({
    queryKey: businessId
      ? [
          ...queryKeys.salesPoints.byBusiness(businessId),
          { includeDeleted },
        ]
      : queryKeys.salesPoints.byBusinessPending(),
    queryFn: ({ signal }) =>
      fetchSalesPoints(businessId as string, { includeDeleted }, signal),
    enabled,
  });
}

export function useCreateSalesPointMutation(businessId: string) {
  return useMutation({
    mutationFn: (input: CreateSalesPointBody) =>
      createSalesPoint(businessId, input),
    onSuccess: useInvalidateOnSuccess(queryKeys.salesPoints.byBusiness(businessId)),
  });
}

export function useUpdateSalesPointMutation(businessId: string) {
  return useMutation({
    mutationFn: ({
      salesPointId,
      input,
    }: {
      salesPointId: string;
      input: UpdateSalesPointBody;
    }) => updateSalesPoint(businessId, salesPointId, input),
    onSuccess: useInvalidateOnSuccess(queryKeys.salesPoints.byBusiness(businessId)),
  });
}

export function useReissueSalesPointQrMutation(businessId: string) {
  return useMutation({
    mutationFn: (salesPointId: string) =>
      reissueSalesPointQr(businessId, salesPointId),
    onSuccess: useInvalidateOnSuccess(queryKeys.salesPoints.byBusiness(businessId)),
  });
}

export function useDeleteSalesPointMutation(businessId: string) {
  return useMutation({
    mutationFn: (salesPointId: string) =>
      deleteSalesPoint(businessId, salesPointId),
    onSuccess: useInvalidateOnSuccess(queryKeys.salesPoints.byBusiness(businessId)),
  });
}

export function useReactivateSalesPointMutation(businessId: string) {
  return useMutation({
    mutationFn: (salesPointId: string) =>
      reactivateSalesPoint(businessId, salesPointId),
    onSuccess: useInvalidateOnSuccess(queryKeys.salesPoints.byBusiness(businessId)),
  });
}
