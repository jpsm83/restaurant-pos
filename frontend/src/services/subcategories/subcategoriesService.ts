/**
 * Venue subcategory tree service.
 *
 * `GET /api/v1/business/:businessId/subcategories` seeds and returns the tree.
 * Writes (`POST`/`PATCH`/`DELETE`) are manager-or-above and invalidate the
 * same query key.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SellableMainCategory } from "restaurant-pos-packages/enums";
import type {
  SubcategoryTree,
  SubcategoryTreeNode,
} from "restaurant-pos-packages/interfaces/ISubcategory";
import { http } from "../http";
import { queryKeys } from "../queryKeys";
import { toServiceRequestError } from "../serviceErrors";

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
  try {
    const { data } = await http.post<SubcategoryTreeNode>(
      treeUrl(businessId),
      input,
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "subcategoriesCreate");
  }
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
  try {
    const { data } = await http.delete<SubcategoryTreeNode>(
      `${treeUrl(businessId)}/${subcategoryId}`,
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "subcategoriesDelete");
  }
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
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: CreateSubcategoryInput) =>
      createSubcategory(businessId, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.subcategories.byBusiness(businessId),
      });
    },
  });
}

export function useRenameSubcategoryMutation(businessId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: { subcategoryId: string; label: string }) =>
      renameSubcategory(businessId, input.subcategoryId, input.label),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.subcategories.byBusiness(businessId),
      });
    },
  });
}

export function useDeleteSubcategoryMutation(businessId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (subcategoryId: string) =>
      deleteSubcategory(businessId, subcategoryId),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.subcategories.byBusiness(businessId),
      });
    },
  });
}
