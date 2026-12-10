/**
 * Venue served sales-points service.
 *
 * `GET /api/v1/business/:businessId/sales-points` lists active points for
 * Manage authoring. `POST` creates a served point (manager-or-above).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SalesPointView } from "restaurant-pos-packages/interfaces/ISalesPoint";
import type { CreateSalesPointBody } from "restaurant-pos-packages/schemas/salesPoints";
import { http } from "../http";
import { queryKeys } from "../queryKeys";
import { toServiceRequestError } from "../serviceErrors";

export type { SalesPointView };

function pointsUrl(businessId: string): string {
  return `/api/v1/business/${businessId}/sales-points`;
}

export async function fetchSalesPoints(
  businessId: string,
  signal?: AbortSignal,
): Promise<SalesPointView[]> {
  try {
    const { data } = await http.get<SalesPointView[]>(pointsUrl(businessId), {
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

export function useSalesPointsQuery(
  businessId: string | undefined,
  options: { enabled?: boolean } = {},
) {
  const enabled = (options.enabled ?? true) && Boolean(businessId);

  return useQuery({
    queryKey: businessId
      ? queryKeys.salesPoints.byBusiness(businessId)
      : queryKeys.salesPoints.byBusinessPending(),
    queryFn: ({ signal }) => fetchSalesPoints(businessId as string, signal),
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
