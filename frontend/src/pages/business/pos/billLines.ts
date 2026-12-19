/**
 * Billing-state predicates for sent POS lines, shared by the bill section
 * (corrections, discount) and the pay screen (by-lines selection) so every
 * surface reads a line's chargeability the same way.
 */
import type { PosOrderView } from "@/services/orders/ordersService";
import { unchargedBillingStatusEnums } from "restaurant-pos-packages/enums";

export const isUnchargedLine = (order: PosOrderView): boolean =>
  order.billingStatus !== undefined &&
  (unchargedBillingStatusEnums as readonly string[]).includes(
    order.billingStatus,
  );

/** Void/invitation apply while the line is still chargeable. */
export const canVoidOrInviteLine = (order: PosOrderView): boolean =>
  !isUnchargedLine(order);

/**
 * A still-open line is chargeable: owed, discountable, and selectable for
 * a by-lines split. Void/invitation lines stay on the bill uncharged, and
 * a paid line is settled — neither forms part of what is owed.
 */
export const isChargeableLine = (order: PosOrderView): boolean =>
  order.billingStatus === undefined || order.billingStatus === "Open";
