/**
 * Billing reasons are staff records.
 *
 * A manager (or admin, or Owner) at the order's business can see the code and
 * any Other note. Every other caller, including customers and floor staff
 * below manager, receives the order without those fields.
 */

import { meetsBusinessLayer } from "../access/requireBusinessLayer.ts";
import { resolveEffectiveAccess } from "../access/resolveEffectiveAccess.ts";

/** Fields a bill line needs, including the staff-only reason. */
export const BILL_ORDER_SELECT =
  "+billingReasonCode +billingReasonNote billingStatus orderStatus orderGrossPrice orderNetPrice orderTaxAmount orderTipTaxAmount paymentMethod allergens promotionApplyed discountPercentage createdAt businessGoodId addOns";

export function sessionUserId(
  session: { type?: string; id?: string } | undefined,
): string | undefined {
  if (session?.type === "user" && session.id) return session.id;
  return undefined;
}

export function hideBillingReason<T extends object>(order: T): T {
  const copy = { ...order } as T & {
    billingReasonCode?: unknown;
    billingReasonNote?: unknown;
  };
  delete copy.billingReasonCode;
  delete copy.billingReasonNote;
  return copy;
}

async function managerBusinessIds(
  userId: string | undefined,
  businessIds: unknown[],
): Promise<Set<string>> {
  const visible = new Set<string>();
  if (!userId) return visible;

  const ids = [...new Set(businessIds.map((id) => String(id)).filter(Boolean))];
  await Promise.all(
    ids.map(async (businessId) => {
      const access = await resolveEffectiveAccess({ userId, businessId });
      if (meetsBusinessLayer(access, "manager")) visible.add(businessId);
    }),
  );
  return visible;
}

export async function presentOrdersForCaller<T extends { businessId?: unknown }>(
  orders: T[],
  userId: string | undefined,
): Promise<T[]> {
  const visible = await managerBusinessIds(
    userId,
    orders.map((order) => order.businessId),
  );
  return orders.map((order) =>
    visible.has(String(order.businessId)) ? order : hideBillingReason(order),
  );
}

interface BillOrder {
  billingReasonCode?: string;
  billingReasonNote?: string;
}

interface BillSitting {
  businessId?: unknown;
  batches?: Array<{ orders?: Array<BillOrder | string> }>;
}

/** Strip reasons from populated bill lines the caller may not review. */
export async function presentSittingsForCaller<T extends BillSitting>(
  sittings: T[],
  userId: string | undefined,
): Promise<T[]> {
  const visible = await managerBusinessIds(
    userId,
    sittings.map((sitting) => sitting.businessId),
  );
  return sittings.map((sitting) => {
    if (visible.has(String(sitting.businessId))) return sitting;
    return {
      ...sitting,
      batches: sitting.batches?.map((batch) => ({
        ...batch,
        orders: batch.orders?.map((order) =>
          order && typeof order === "object" ? hideBillingReason(order) : order,
        ),
      })),
    };
  });
}
