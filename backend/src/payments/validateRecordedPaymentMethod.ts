/**
 * Post-parse method guard: a recorded payment's type and branch must be a
 * recordable pair. Cash has the single Cash branch; Card carries one of the
 * six card networks.
 */
import { cardMethodBranchValues } from "restaurant-pos-packages/schemas/payment";

const CARD_BRANCHES = new Set<string>(cardMethodBranchValues);

export default function validateRecordedPaymentMethod(
  paymentMethodType: string,
  methodBranch: string,
): true | string {
  if (paymentMethodType === "Cash") {
    return methodBranch === "Cash" ? true : "Invalid cash branch!";
  }
  if (paymentMethodType === "Card") {
    return CARD_BRANCHES.has(methodBranch)
      ? true
      : `Invalid card network: ${methodBranch}`;
  }
  return `Invalid payment method type: ${paymentMethodType}`;
}
