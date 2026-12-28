/**
 * Venue business-goods service.
 *
 * `GET /api/v1/business/:businessId/goods` lists goods. `POST` creates a
 * simple good. `PATCH .../goods/:businessGoodId` saves an edit of the
 * client-settable fields. Mark/clear 86 use dedicated POSTs. DELETE soft-deletes;
 * `POST .../reactivate` restores. Image writes use multipart (`images` files +
 * `imageIds` keep list). Creates, deletes, and reactivates replay with one
 * `Idempotency-Key` per intentional act; edits and 86 toggles stay natural
 * repeats. Writes invalidate the list key.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import type {
  ManagerBusinessGoodView,
} from "restaurant-pos-packages/interfaces/IBusinessGood";
import {
  createBusinessGoodBodySchema,
  type CreateBusinessGoodBody,
  type UpdateBusinessGoodBody,
} from "restaurant-pos-packages/schemas/businessGood";
import { http } from "../http";
import {
  attemptPayloadSignature,
  runKeyedAttempt,
} from "../idempotencyKey";
import { multipartFormDataConfig } from "../multipartRequest";
import { queryKeys } from "../queryKeys";
import { toServiceRequestError } from "../serviceErrors";
import { useInvalidateOnSuccess } from "../useInvalidateOnSuccess";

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

type ImageFileSignature = {
  filename: string;
  mimetype: string;
  size: number;
  digest: string | null;
};

async function imageFileDigest(file: File): Promise<string | null> {
  if (
    typeof file.arrayBuffer !== "function" ||
    !globalThis.crypto?.subtle
  ) {
    return null;
  }
  try {
    const hash = await globalThis.crypto.subtle.digest(
      "SHA-256",
      await file.arrayBuffer(),
    );
    return Array.from(new Uint8Array(hash), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
  } catch {
    return null;
  }
}

async function imageFileSignature(
  files: File[] | undefined,
): Promise<ImageFileSignature[]> {
  return Promise.all(
    (files ?? []).map(async (file) => ({
      filename: file.name,
      mimetype: file.type,
      size: file.size,
      digest: await imageFileDigest(file),
    })),
  );
}

function createGoodSignature(
  businessId: string,
  fields: CreateBusinessGoodBody,
  files: File[] | undefined,
): Promise<string> {
  return imageFileSignature(files).then(
    (fileSignatures) =>
      `createBusinessGood:${businessId}:${attemptPayloadSignature({
        fields,
        files: fileSignatures,
      })}`,
  );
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
  const { imageFiles, ...rawFields } = input;
  const parsedFields = createBusinessGoodBodySchema.safeParse(rawFields);
  const fields = parsedFields.success ? parsedFields.data : rawFields;
  const signature = await createGoodSignature(
    businessId,
    fields,
    imageFiles,
  );
  return runKeyedAttempt(
    signature,
    "goodsCreate",
    async (headers) => {
      if (imageFiles && imageFiles.length > 0) {
        const form = new FormData();
        appendGoodFields(form, fields);
        appendImageFiles(form, imageFiles);
        const { data } = await http.post<ManagerBusinessGoodView>(
          goodsUrl(businessId),
          form,
          { ...multipartFormDataConfig, headers },
        );
        return data;
      }
      const { data } = await http.post<ManagerBusinessGoodView>(
        goodsUrl(businessId),
        fields,
        { headers },
      );
      return data;
    },
  );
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
  return useMutation({
    mutationFn: (input: CreateBusinessGoodInput) =>
      createBusinessGood(businessId, input),
    onSuccess: useInvalidateOnSuccess(queryKeys.goods.byBusinessPrefix(businessId)),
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

    // imageIds only ever travels on the multipart path above.
    const jsonBody: UpdateBusinessGoodInput = { ...fields };
    delete jsonBody.imageIds;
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
  return useMutation({
    mutationFn: (input: { businessGoodId: string } & UpdateBusinessGoodInput) => {
      const { businessGoodId, ...body } = input;
      return updateBusinessGood(businessId, businessGoodId, body);
    },
    onSuccess: useInvalidateOnSuccess(queryKeys.goods.byBusinessPrefix(businessId)),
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

export function useMarkBusinessGoodUnavailableMutation(businessId: string) {
  return useMutation({
    mutationFn: (businessGoodId: string) =>
      markBusinessGoodUnavailable(businessId, businessGoodId),
    onSuccess: useInvalidateOnSuccess(queryKeys.goods.byBusinessPrefix(businessId)),
  });
}

export function useClearBusinessGoodUnavailableMutation(businessId: string) {
  return useMutation({
    mutationFn: (businessGoodId: string) =>
      clearBusinessGoodUnavailable(businessId, businessGoodId),
    onSuccess: useInvalidateOnSuccess(queryKeys.goods.byBusinessPrefix(businessId)),
  });
}

export async function deleteBusinessGood(
  businessId: string,
  businessGoodId: string,
): Promise<void> {
  await runKeyedAttempt(
    `deleteBusinessGood:${businessId}:${businessGoodId}`,
    "goodsDelete",
    async (headers) => {
      await http.delete(`${goodsUrl(businessId)}/${businessGoodId}`, {
        headers,
      });
    },
  );
}

export async function reactivateBusinessGood(
  businessId: string,
  businessGoodId: string,
): Promise<ManagerBusinessGoodView> {
  return runKeyedAttempt(
    `reactivateBusinessGood:${businessId}:${businessGoodId}`,
    "goodsReactivate",
    async (headers) => {
      const { data } = await http.post<ManagerBusinessGoodView>(
        `${goodsUrl(businessId)}/${businessGoodId}/reactivate`,
        undefined,
        { headers },
      );
      return data;
    },
  );
}

export function useDeleteBusinessGoodMutation(businessId: string) {
  return useMutation({
    mutationFn: (businessGoodId: string) =>
      deleteBusinessGood(businessId, businessGoodId),
    onSuccess: useInvalidateOnSuccess(queryKeys.goods.byBusinessPrefix(businessId)),
  });
}

export function useReactivateBusinessGoodMutation(businessId: string) {
  return useMutation({
    mutationFn: (businessGoodId: string) =>
      reactivateBusinessGood(businessId, businessGoodId),
    onSuccess: useInvalidateOnSuccess(queryKeys.goods.byBusinessPrefix(businessId)),
  });
}
