/**
 * Venue subcategory tree service.
 *
 * `GET /api/v1/business/:businessId/subcategories` seeds and returns the tree.
 * Writes (`POST`/`PATCH`/`DELETE`) are manager-or-above and invalidate the
 * same query key. Creates and deletes replay with one `Idempotency-Key` per
 * intentional act; renames stay natural repeats.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import type { SellableMainCategory } from "restaurant-pos-packages/enums";
import type {
  SubcategoryTree,
  SubcategoryTreeNode,
} from "restaurant-pos-packages/interfaces/ISubcategory";
import { createSubcategoryBodySchema } from "restaurant-pos-packages/schemas/subcategory";
import { http } from "../http";
import {
  attemptPayloadSignature,
  runKeyedAttempt,
} from "../idempotencyKey";
import { queryKeys } from "../queryKeys";
import { toServiceRequestError } from "../serviceErrors";
import { useInvalidateOnSuccess } from "../useInvalidateOnSuccess";

export type { SubcategoryTree, SubcategoryTreeNode };

export type CreateSubcategoryInput = {
  label: string;
  mainCategory: SellableMainCategory;
  parentId?: string;
};

function treeUrl(businessId: string): string {
  return `/api/v1/business/${businessId}/subcategories`;
}

export async function fetchSubcategoryTree(
  businessId: string,
  signal?: AbortSignal,
): Promise<SubcategoryTree> {
  try {
    const { data } = await http.get<SubcategoryTree>(treeUrl(businessId), {
      signal,
    });
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "subcategoriesFetch");
  }
}

export async function createSubcategory(
  businessId: string,
  input: CreateSubcategoryInput,
): Promise<SubcategoryTreeNode> {
  const parsed = createSubcategoryBodySchema.safeParse(input);
  const label = parsed.success ? parsed.data.label : input.label;
  const parentId =
    (parsed.success ? parsed.data.parentId : input.parentId)?.trim() ||
    undefined;
  const body: CreateSubcategoryInput = {
    label,
    mainCategory: input.mainCategory,
    ...(parentId ? { parentId } : {}),
  };
  const signature = `createSubcategory:${businessId}:${attemptPayloadSignature(body)}`;
  return runKeyedAttempt(signature, "subcategoriesCreate", async (headers) => {
    const { data } = await http.post<SubcategoryTreeNode>(
      treeUrl(businessId),
      body,
      { headers },
    );
    return data;
  });
}

export async function renameSubcategory(
  businessId: string,
  subcategoryId: string,
  label: string,
): Promise<SubcategoryTreeNode> {
  try {
    const { data } = await http.patch<SubcategoryTreeNode>(
      `${treeUrl(businessId)}/${subcategoryId}`,
      { label },
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "subcategoriesUpdate");
  }
}

export async function deleteSubcategory(
  businessId: string,
  subcategoryId: string,
): Promise<SubcategoryTreeNode> {
  return runKeyedAttempt(
    `deleteSubcategory:${businessId}:${subcategoryId}`,
    "subcategoriesDelete",
    async (headers) => {
      const { data } = await http.delete<SubcategoryTreeNode>(
        `${treeUrl(businessId)}/${subcategoryId}`,
        { headers },
      );
      return data;
    },
  );
}

export function useSubcategoryTreeQuery(
  businessId: string | undefined,
  options: { enabled?: boolean } = {},
) {
  const enabled = (options.enabled ?? true) && Boolean(businessId);

  return useQuery({
    queryKey: businessId
      ? queryKeys.subcategories.byBusiness(businessId)
      : queryKeys.subcategories.byBusinessPending(),
    queryFn: ({ signal }) =>
      fetchSubcategoryTree(businessId as string, signal),
    enabled,
  });
}

export function useCreateSubcategoryMutation(businessId: string) {
  return useMutation({
    mutationFn: (input: CreateSubcategoryInput) =>
      createSubcategory(businessId, input),
    onSuccess: useInvalidateOnSuccess(queryKeys.subcategories.byBusiness(businessId)),
  });
}

export function useRenameSubcategoryMutation(businessId: string) {
  return useMutation({
    mutationFn: (input: { subcategoryId: string; label: string }) =>
      renameSubcategory(businessId, input.subcategoryId, input.label),
    onSuccess: useInvalidateOnSuccess(queryKeys.subcategories.byBusiness(businessId)),
  });
}

export function useDeleteSubcategoryMutation(businessId: string) {
  return useMutation({
    mutationFn: (subcategoryId: string) =>
      deleteSubcategory(businessId, subcategoryId),
    onSuccess: useInvalidateOnSuccess(queryKeys.subcategories.byBusiness(businessId)),
  });
}
