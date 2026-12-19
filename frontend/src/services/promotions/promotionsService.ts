/**
 * Venue promotions service for POS draft estimates.
 *
 * `GET /api/v1/promotions/business/:businessId` lists the venue's
 * promotions with their target goods populated; a venue with none reads as
 * an empty list. Targets are normalised to id strings so the shared
 * promotion-pricing algorithm can consume them directly.
 */
import { useQuery } from "@tanstack/react-query";
import type { PromotionPricingPromotion } from "restaurant-pos-packages/utils/promotionPricing";

import { http } from "../http";
import { queryKeys } from "../queryKeys";
import { toServiceRequestError } from "../serviceErrors";

type PromotionTargetRef = string | { _id?: string; id?: string };

interface PromotionListEntry extends Omit<
  PromotionPricingPromotion,
  "businessGoodsToApplyIds"
> {
  businessGoodsToApplyIds?: PromotionTargetRef[] | null;
}

function targetId(target: PromotionTargetRef): string {
  return typeof target === "string" ? target : (target._id ?? target.id ?? "");
}

export async function fetchBusinessPromotions(
  businessId: string,
  signal?: AbortSignal,
): Promise<PromotionPricingPromotion[]> {
  try {
    const { data } = await http.get<PromotionListEntry[]>(
      `/api/v1/promotions/business/${businessId}`,
      { signal },
    );
    return data.map((entry) => ({
      ...entry,
      businessGoodsToApplyIds: (entry.businessGoodsToApplyIds ?? [])
        .map(targetId)
        .filter(Boolean),
    }));
  } catch (error) {
    // The promotions read answers 404 when the venue has none.
    const failure = toServiceRequestError(error, "promotionsFetch");
    if (failure.status === 404) return [];
    throw failure;
  }
}

export function useBusinessPromotionsQuery(
  businessId: string | undefined,
  options: { enabled?: boolean } = {},
) {
  const enabled = (options.enabled ?? true) && Boolean(businessId);
  return useQuery({
    queryKey: businessId
      ? queryKeys.promotions.byBusiness(businessId)
      : queryKeys.promotions.byBusinessPending(),
    queryFn: ({ signal }) => fetchBusinessPromotions(businessId as string, signal),
    enabled,
  });
}
