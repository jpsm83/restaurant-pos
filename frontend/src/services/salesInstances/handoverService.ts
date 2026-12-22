/**
 * Staff-tab responsibility handover.
 *
 * Receiver-initiated request / accept / decline / cancel POSTs next to the
 * instance. The caller is the signed-in Business session, so there is no body
 * and no act-as header.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { http } from "../http";
import { runKeyedAttempt } from "../idempotencyKey";
import { queryKeys } from "../queryKeys";
import { useInvalidateOnSuccess } from "../useInvalidateOnSuccess";

type HandoverAction = "request" | "accept" | "decline" | "cancel";

async function postHandover(
  salesInstanceId: string,
  action: HandoverAction,
  operation: "handoverRequest" | "handoverAccept" | "handoverDecline" | "handoverCancel",
): Promise<void> {
  await runKeyedAttempt(
    `handover:${salesInstanceId}:${action}`,
    operation,
    async (headers) => {
      await http.post(
        `/api/v1/salesInstances/${salesInstanceId}/handover/${action}`,
        undefined,
        { headers },
      );
    },
  );
}

export function requestHandover(salesInstanceId: string): Promise<void> {
  return postHandover(salesInstanceId, "request", "handoverRequest");
}

export function acceptHandover(salesInstanceId: string): Promise<void> {
  return postHandover(salesInstanceId, "accept", "handoverAccept");
}

export function declineHandover(salesInstanceId: string): Promise<void> {
  return postHandover(salesInstanceId, "decline", "handoverDecline");
}

export function cancelHandover(salesInstanceId: string): Promise<void> {
  return postHandover(salesInstanceId, "cancel", "handoverCancel");
}

/**
 * Inbox accept/decline mutation. The session-derived inbox may hold requests
 * from more than one Business, so this mutation does not scope invalidation to
 * a single venue: it invalidates the inbox (the decision notification lands).
 */
export function useHandoverDecisionMutation() {
  return useMutation({
    mutationFn: (input: {
      salesInstanceId: string;
      action: "accept" | "decline";
    }) =>
      input.action === "accept"
        ? acceptHandover(input.salesInstanceId)
        : declineHandover(input.salesInstanceId),
    onSuccess: useInvalidateOnSuccess(queryKeys.notifications.inboxAll()),
  });
}

/**
 * Shared handover mutation with the business-scoped POS and inbox invalidation.
 * `onSuccess` invalidates the POS list (responsibility changed) and the inbox
 * (the decision notification lands).
 */
export function useHandoverMutation(businessId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: {
      salesInstanceId: string;
      action: HandoverAction;
    }) => {
      switch (input.action) {
        case "request":
          return requestHandover(input.salesInstanceId);
        case "accept":
          return acceptHandover(input.salesInstanceId);
        case "decline":
          return declineHandover(input.salesInstanceId);
        case "cancel":
          return cancelHandover(input.salesInstanceId);
      }
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.salesPoints.pos(businessId),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.notifications.inboxAll(),
      });
    },
  });
}
