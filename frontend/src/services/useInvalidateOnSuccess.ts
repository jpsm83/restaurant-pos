/**
 * Shared React Query mutation invalidation helper.
 *
 * Returns an `onSuccess` callback that invalidates exactly the provided
 * query keys, so venue-scoped service hooks don't repeat the same
 * `invalidateQueries` block verbatim.
 */
import { useQueryClient, type QueryKey } from "@tanstack/react-query";

export function useInvalidateOnSuccess(
  ...queryKeys: QueryKey[]
): () => void {
  const queryClient = useQueryClient();

  return () => {
    for (const queryKey of queryKeys) {
      void queryClient.invalidateQueries({ queryKey });
    }
  };
}
