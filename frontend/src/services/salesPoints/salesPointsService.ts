/**
 * Venue served sales-points service.
 *
 * `GET /api/v1/business/:businessId/sales-points` lists active points for
 * Manage authoring. `POST` creates a served point (manager-or-above).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  PosSalesPointView,
  SalesPointView,
} from "restaurant-pos-packages/interfaces/ISalesPoint";
import type {
  CreateSalesPointBody,
  UpdateSalesPointBody,
} from "restaurant-pos-packages/schemas/salesPoints";
import { http } from "../http";
import { queryKeys } from "../queryKeys";
import { toServiceRequestError } from "../serviceErrors";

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
  try {
    const { data } = await http.post<SalesPointView>(
      pointsUrl(businessId),
      input,
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "salesPointsCreate");
  }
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
  try {
    const { data } = await http.post<SalesPointView>(
      `${pointsUrl(businessId)}/${salesPointId}/reissue-qr`,
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "salesPointsReissueQr");
  }
}

export async function deleteSalesPoint(
  businessId: string,
  salesPointId: string,
): Promise<void> {
  try {
    await http.delete(`${pointsUrl(businessId)}/${salesPointId}`);
  } catch (error) {
    throw toServiceRequestError(error, "salesPointsDelete");
  }
}

export async function reactivateSalesPoint(
  businessId: string,
  salesPointId: string,
): Promise<SalesPointView> {
  try {
    const { data } = await http.post<SalesPointView>(
      `${pointsUrl(businessId)}/${salesPointId}/reactivate`,
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "salesPointsReactivate");
  }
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
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: CreateSalesPointBody) =>
      createSalesPoint(businessId, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.salesPoints.byBusiness(businessId),
      });
    },
  });
}

export function useUpdateSalesPointMutation(businessId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      salesPointId,
      input,
    }: {
      salesPointId: string;
      input: UpdateSalesPointBody;
    }) => updateSalesPoint(businessId, salesPointId, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.salesPoints.byBusiness(businessId),
      });
    },
  });
}

export function useReissueSalesPointQrMutation(businessId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (salesPointId: string) =>
      reissueSalesPointQr(businessId, salesPointId),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.salesPoints.byBusiness(businessId),
      });
    },
  });
}

export function useDeleteSalesPointMutation(businessId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (salesPointId: string) =>
      deleteSalesPoint(businessId, salesPointId),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.salesPoints.byBusiness(businessId),
      });
    },
  });
}

export function useReactivateSalesPointMutation(businessId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (salesPointId: string) =>
      reactivateSalesPoint(businessId, salesPointId),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.salesPoints.byBusiness(businessId),
      });
    },
  });
}
