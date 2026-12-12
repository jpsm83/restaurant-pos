/**
 * Shared React Query mutation invalidation helper.
 *
 * Returns an `onSuccess` callback that invalidates exactly the provided
 * query key, so venue-scoped service hooks don't repeat the same single-key
 * `invalidateQueries` block verbatim.
 */
import { useQueryClient, type QueryKey } from "@tanstack/react-query";

export function useInvalidateOnSuccess(queryKey: QueryKey): () => void {
  const queryClient = useQueryClient();

  return () => {
    void queryClient.invalidateQueries({ queryKey });
  };
}
