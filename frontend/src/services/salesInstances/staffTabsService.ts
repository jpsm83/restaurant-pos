/**
 * Staff-tab open from Service → POS.
 *
 * `POST /api/v1/salesInstances` opens a tab on a served point. The server
 * stores the opener as the responsible employee.
 */
import { useMutation } from "@tanstack/react-query";
import { http } from "../http";
import { queryKeys } from "../queryKeys";
import { toServiceRequestError } from "../serviceErrors";
import { useInvalidateOnSuccess } from "../useInvalidateOnSuccess";

export interface OpenStaffTabInput {
  businessId: string;
  salesPointId: string;
  guests: number;
  clientName?: string;
}

export async function openStaffTab(input: OpenStaffTabInput): Promise<void> {
  const { businessId, salesPointId, guests, clientName } = input;
  try {
    await http.post("/api/v1/salesInstances", {
      businessId,
      salesPointId,
      guests,
      ...(clientName ? { clientName } : {}),
    });
  } catch (error) {
    throw toServiceRequestError(error, "staffTabsOpen");
  }
}

export function useOpenStaffTabMutation(businessId: string) {
  return useMutation({
    mutationFn: (input: Omit<OpenStaffTabInput, "businessId">) =>
      openStaffTab({ ...input, businessId }),
    onSuccess: useInvalidateOnSuccess(queryKeys.salesPoints.pos(businessId)),
  });
}
