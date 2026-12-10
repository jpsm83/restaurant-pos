/**
 * Venue business-goods service.
 *
 * `GET /api/v1/business/:businessId/goods` lists goods. `POST` creates a
 * simple good. `PATCH .../goods/:businessGoodId` saves an edit of the
 * client-settable fields. Mark/clear 86 use dedicated POSTs. DELETE soft-deletes;
 * `POST .../reactivate` restores. Image writes use multipart (`images` files +
 * `imageIds` keep list). Writes invalidate the list key.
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
import { multipartFormDataConfig } from "../multipartRequest";
import { queryKeys } from "../queryKeys";
import { toServiceRequestError } from "../serviceErrors";

export type { ManagerBusinessGoodView };

export type CreateBusinessGoodInput = CreateBusinessGoodBody & {
  imageFiles?: File[];
};

export type UpdateBusinessGoodInput = UpdateBusinessGoodBody & {
  imageFiles?: File[];
};

const IMAGE_FILE_FIELD = "images";

function goodsUrl(businessId: string): string {
  return `/api/v1/business/${businessId}/goods`;
}

function appendGoodFields(
  form: FormData,
  input: CreateBusinessGoodBody | UpdateBusinessGoodBody,
): void {
  form.append("name", input.name);
  form.append("keyword", input.keyword);
  form.append("mainCategory", input.mainCategory);
  form.append("subcategoryId", input.subcategoryId);
  form.append("taxCategory", input.taxCategory);
  form.append("sellingPrice", String(input.sellingPrice));
  form.append("preparationTime", String(input.preparationTime));
  form.append("onMenu", String(input.onMenu));
  form.append("addOn", String(input.addOn));
  form.append("choiceGroupIds", JSON.stringify(input.choiceGroupIds));
  if (input.description !== undefined) {
    form.append("description", input.description);
  }
}

function appendImageFiles(form: FormData, files: File[] | undefined): void {
  for (const file of files ?? []) {
    form.append(IMAGE_FILE_FIELD, file, file.name);
  }
}

export async function fetchBusinessGoods(
  businessId: string,
  options: { addOn?: boolean; includeDeleted?: boolean } = {},
  signal?: AbortSignal,
): Promise<ManagerBusinessGoodView[]> {
  try {
    const params: Record<string, boolean> = {};
    if (options.addOn !== undefined) params.addOn = options.addOn;
    if (options.includeDeleted !== undefined) {
      params.includeDeleted = options.includeDeleted;
    }
    const { data } = await http.get<ManagerBusinessGoodView[]>(
      goodsUrl(businessId),
      {
        signal,
        params: Object.keys(params).length > 0 ? params : undefined,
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
  const { imageFiles, ...fields } = input;
  try {
    if (imageFiles && imageFiles.length > 0) {
      const form = new FormData();
      appendGoodFields(form, fields);
      appendImageFiles(form, imageFiles);
      const { data } = await http.post<ManagerBusinessGoodView>(
        goodsUrl(businessId),
        form,
        multipartFormDataConfig,
      );
      return data;
    }
    const { data } = await http.post<ManagerBusinessGoodView>(
      goodsUrl(businessId),
      fields,
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "goodsCreate");
  }
}

export function useBusinessGoodsQuery(
  businessId: string | undefined,
  options: {
    enabled?: boolean;
    addOn?: boolean;
    includeDeleted?: boolean;
  } = {},
) {
  const enabled = (options.enabled ?? true) && Boolean(businessId);
  const listOptions = {
    addOn: options.addOn,
    includeDeleted: options.includeDeleted,
  };

  return useQuery({
    queryKey: businessId
      ? queryKeys.goods.byBusiness(businessId, listOptions)
      : queryKeys.goods.byBusinessPending(),
    queryFn: ({ signal }) =>
      fetchBusinessGoods(businessId as string, listOptions, signal),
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
  const { imageFiles, ...fields } = input;
  const touchingImages =
    fields.imageIds !== undefined || (imageFiles?.length ?? 0) > 0;

  try {
    if (touchingImages) {
      const form = new FormData();
      appendGoodFields(form, fields);
      form.append("imageIds", JSON.stringify(fields.imageIds ?? []));
      appendImageFiles(form, imageFiles);
      const { data } = await http.patch<ManagerBusinessGoodView>(
        `${goodsUrl(businessId)}/${businessGoodId}`,
        form,
        multipartFormDataConfig,
      );
      return data;
    }

    const { imageIds: _drop, ...jsonBody } = fields;
    const { data } = await http.patch<ManagerBusinessGoodView>(
      `${goodsUrl(businessId)}/${businessGoodId}`,
      jsonBody,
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

export async function markBusinessGoodUnavailable(
  businessId: string,
  businessGoodId: string,
): Promise<ManagerBusinessGoodView> {
  try {
    const { data } = await http.post<ManagerBusinessGoodView>(
      `${goodsUrl(businessId)}/${businessGoodId}/mark-unavailable`,
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "goodsMarkUnavailable");
  }
}

export async function clearBusinessGoodUnavailable(
  businessId: string,
  businessGoodId: string,
): Promise<ManagerBusinessGoodView> {
  try {
    const { data } = await http.post<ManagerBusinessGoodView>(
      `${goodsUrl(businessId)}/${businessGoodId}/clear-unavailable`,
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "goodsClearUnavailable");
  }
}

function useInvalidateGoodsOnSuccess(businessId: string) {
  const queryClient = useQueryClient();
  return {
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.goods.byBusinessPrefix(businessId),
      });
    },
  };
}

export function useMarkBusinessGoodUnavailableMutation(businessId: string) {
  return useMutation({
    mutationFn: (businessGoodId: string) =>
      markBusinessGoodUnavailable(businessId, businessGoodId),
    ...useInvalidateGoodsOnSuccess(businessId),
  });
}

export function useClearBusinessGoodUnavailableMutation(businessId: string) {
  return useMutation({
    mutationFn: (businessGoodId: string) =>
      clearBusinessGoodUnavailable(businessId, businessGoodId),
    ...useInvalidateGoodsOnSuccess(businessId),
  });
}

export async function deleteBusinessGood(
  businessId: string,
  businessGoodId: string,
): Promise<void> {
  try {
    await http.delete(`${goodsUrl(businessId)}/${businessGoodId}`);
  } catch (error) {
    throw toServiceRequestError(error, "goodsDelete");
  }
}

export async function reactivateBusinessGood(
  businessId: string,
  businessGoodId: string,
): Promise<ManagerBusinessGoodView> {
  try {
    const { data } = await http.post<ManagerBusinessGoodView>(
      `${goodsUrl(businessId)}/${businessGoodId}/reactivate`,
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "goodsReactivate");
  }
}

export function useDeleteBusinessGoodMutation(businessId: string) {
  return useMutation({
    mutationFn: (businessGoodId: string) =>
      deleteBusinessGood(businessId, businessGoodId),
    ...useInvalidateGoodsOnSuccess(businessId),
  });
}

export function useReactivateBusinessGoodMutation(businessId: string) {
  return useMutation({
    mutationFn: (businessGoodId: string) =>
      reactivateBusinessGood(businessId, businessGoodId),
    ...useInvalidateGoodsOnSuccess(businessId),
  });
}
