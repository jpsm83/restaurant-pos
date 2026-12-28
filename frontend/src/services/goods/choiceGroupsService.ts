/**
 * Venue choice-group service.
 *
 * `GET /api/v1/business/:businessId/choice-groups` lists groups ordered by
 * name. Writes (`POST`/`PATCH`/`DELETE`) are manager-or-above and invalidate
 * the list key (and goods, because assignment reads hydrate groups). Creates
 * and deletes replay with one `Idempotency-Key` per intentional act; edits
 * stay natural repeats.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ChoiceGroupView } from "restaurant-pos-packages/interfaces/IChoiceGroup";
import {
  createChoiceGroupBodySchema,
  type CreateChoiceGroupBody,
  type UpdateChoiceGroupBody,
} from "restaurant-pos-packages/schemas/choiceGroup";
import { http } from "../http";
import {
  attemptPayloadSignature,
  runKeyedAttempt,
} from "../idempotencyKey";
import { queryKeys } from "../queryKeys";
import { toServiceRequestError } from "../serviceErrors";

export type { ChoiceGroupView };

function groupsUrl(businessId: string): string {
  return `/api/v1/business/${businessId}/choice-groups`;
}

export async function fetchChoiceGroups(
  businessId: string,
  signal?: AbortSignal,
): Promise<ChoiceGroupView[]> {
  try {
    const { data } = await http.get<ChoiceGroupView[]>(groupsUrl(businessId), {
      signal,
    });
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "choiceGroupsFetch");
  }
}

export async function createChoiceGroup(
  businessId: string,
  input: CreateChoiceGroupBody,
): Promise<ChoiceGroupView> {
  const parsed = createChoiceGroupBodySchema.safeParse(input);
  const body = parsed.success ? parsed.data : input;
  const signature = `createChoiceGroup:${businessId}:${attemptPayloadSignature(body)}`;
  return runKeyedAttempt(signature, "choiceGroupsCreate", async (headers) => {
    const { data } = await http.post<ChoiceGroupView>(
      groupsUrl(businessId),
      body,
      { headers },
    );
    return data;
  });
}

export async function updateChoiceGroup(
  businessId: string,
  choiceGroupId: string,
  input: UpdateChoiceGroupBody,
): Promise<ChoiceGroupView> {
  try {
    const { data } = await http.patch<ChoiceGroupView>(
      `${groupsUrl(businessId)}/${choiceGroupId}`,
      input,
    );
    return data;
  } catch (error) {
    throw toServiceRequestError(error, "choiceGroupsUpdate");
  }
}

export async function deleteChoiceGroup(
  businessId: string,
  choiceGroupId: string,
): Promise<void> {
  await runKeyedAttempt(
    `deleteChoiceGroup:${businessId}:${choiceGroupId}`,
    "choiceGroupsDelete",
    async (headers) => {
      await http.delete(`${groupsUrl(businessId)}/${choiceGroupId}`, {
        headers,
      });
    },
  );
}

export function useChoiceGroupsQuery(
  businessId: string | undefined,
  options: { enabled?: boolean } = {},
) {
  const enabled = (options.enabled ?? true) && Boolean(businessId);

  return useQuery({
    queryKey: businessId
      ? queryKeys.choiceGroups.byBusiness(businessId)
      : queryKeys.choiceGroups.byBusinessPending(),
    queryFn: ({ signal }) =>
      fetchChoiceGroups(businessId as string, signal),
    enabled,
  });
}

function invalidateChoiceGroupCaches(
  queryClient: ReturnType<typeof useQueryClient>,
  businessId: string,
) {
  void queryClient.invalidateQueries({
    queryKey: queryKeys.choiceGroups.byBusiness(businessId),
  });
  void queryClient.invalidateQueries({
    queryKey: queryKeys.goods.byBusinessPrefix(businessId),
  });
}

export function useCreateChoiceGroupMutation(businessId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: CreateChoiceGroupBody) =>
      createChoiceGroup(businessId, input),
    onSuccess: () => invalidateChoiceGroupCaches(queryClient, businessId),
  });
}

export function useUpdateChoiceGroupMutation(businessId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      choiceGroupId,
      ...input
    }: UpdateChoiceGroupBody & { choiceGroupId: string }) =>
      updateChoiceGroup(businessId, choiceGroupId, input),
    onSuccess: () => invalidateChoiceGroupCaches(queryClient, businessId),
  });
}

export function useDeleteChoiceGroupMutation(businessId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (choiceGroupId: string) =>
      deleteChoiceGroup(businessId, choiceGroupId),
    onSuccess: () => invalidateChoiceGroupCaches(queryClient, businessId),
  });
}
