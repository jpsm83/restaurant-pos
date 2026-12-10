/**
 * Venue business-goods service.
 *
 * `GET /api/v1/business/:businessId/goods` lists goods. `POST` creates a
 * simple good. `PATCH .../goods/:businessGoodId` saves an edit of the
 * client-settable fields. Writes are manager-or-above and invalidate the list
 * key.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ManagerBusinessGoodView,
} from "restaurant-pos-packages/interfaces/IBusinessGood";
import type {
  CreateBusinessGoodBody,
  UpdateBusinessGoodBody,
} from "restaurant-pos-packages/schemas/businessGood";
import { http } from "../http";
import { queryKeys } from "../queryKeys";
import { toServiceRequestError } from "../serviceErrors";

export type { ManagerBusinessGoodView };

export type CreateBusinessGoodInput = CreateBusinessGoodBody;
export type UpdateBusinessGoodInput = UpdateBusinessGoodBody;

function goodsUrl(businessId: string): string {
  return `/api/v1/business/${businessId}/goods`;
}

export async function fetchBusinessGoods(
  businessId: string,
  options: { addOn?: boolean } = {},
  signal?: AbortSignal,
): Promise<ManagerBusinessGoodView[]> {
  try {
    const { data } = await http.get<ManagerBusinessGoodView[]>(
      goodsUrl(businessId),
      {
        signal,
        params: options.addOn === undefined ? undefined : { addOn: options.addOn },
      },
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "goodsFetch");
  }
}

export async function createBusinessGood(
  businessId: string,
  input: CreateBusinessGoodInput,
): Promise<ManagerBusinessGoodView> {
  try {
    const { data } = await http.post<ManagerBusinessGoodView>(
      goodsUrl(businessId),
      input,
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "goodsCreate");
  }
}

export function useBusinessGoodsQuery(
  businessId: string | undefined,
  options: { enabled?: boolean; addOn?: boolean } = {},
) {
  const enabled = (options.enabled ?? true) && Boolean(businessId);

  return useQuery({
    queryKey: businessId
      ? queryKeys.goods.byBusiness(businessId, options.addOn)
      : queryKeys.goods.byBusinessPending(),
    queryFn: ({ signal }) =>
      fetchBusinessGoods(
        businessId as string,
        { addOn: options.addOn },
        signal,
      ),
    enabled,
  });
}

export function useCreateBusinessGoodMutation(businessId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: CreateBusinessGoodInput) =>
      createBusinessGood(businessId, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.goods.byBusinessPrefix(businessId),
      });
    },
  });
}

export async function updateBusinessGood(
  businessId: string,
  businessGoodId: string,
  input: UpdateBusinessGoodInput,
): Promise<ManagerBusinessGoodView> {
  try {
    const { data } = await http.patch<ManagerBusinessGoodView>(
      `${goodsUrl(businessId)}/${businessGoodId}`,
      input,
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "goodsUpdate");
  }
}

export function useUpdateBusinessGoodMutation(businessId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { businessGoodId: string } & UpdateBusinessGoodInput) => {
      const { businessGoodId, ...body } = input;
      return updateBusinessGood(businessId, businessGoodId, body);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.goods.byBusinessPrefix(businessId),
      });
    },
  });
}
