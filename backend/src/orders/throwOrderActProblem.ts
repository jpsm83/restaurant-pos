/**
 * One map from an order-act refusal to the problem response.
 *
 * Void, invitation, and cancel share the same reasons. The detail that names
 * the act is the only difference.
 */

import { badRequest, conflict, internal, notFound } from "../errors/appError.ts";

export type OrderAct = "voidOrInvite" | "cancel";

const NOT_SENT: Record<OrderAct, string> = {
  voidOrInvite: "Only a sent order can be voided or invited",
  cancel: "Only a sent order can be cancelled",
};

const NOT_CHARGEABLE: Record<OrderAct, string> = {
  voidOrInvite: "Only an open or paid order can be voided or invited",
  cancel: "Only an open or paid order can be cancelled",
};

const FALLBACK: Record<OrderAct, string> = {
  voidOrInvite: "Failed to void or invite the order",
  cancel: "Failed to cancel the order",
};

export function throwOrderActProblem(
  act: OrderAct,
  failure: { reason: string; detail?: string },
): never {
  switch (failure.reason) {
    case "not_found":
      throw notFound("Order not found!");
    case "not_sent":
      throw conflict(NOT_SENT[act]);
    case "not_chargeable":
      throw conflict(NOT_CHARGEABLE[act]);
    case "day_closed":
      throw conflict("Reopen the work day before changing this bill");
    case "settled":
      throw conflict(
        "A settled order stays final until the work day is reopened",
      );
    case "audit_failed":
      throw internal("Failed to append the void or invitation audit entry");
    case "report_failed":
      throw internal(failure.detail ?? "Failed to update the daily report");
    case "stock_failed":
      throw badRequest(failure.detail ?? "Failed to restore stock");
    default:
      throw badRequest(failure.detail ?? FALLBACK[act]);
  }
}
