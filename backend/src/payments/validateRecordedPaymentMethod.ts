/**
 * Post-parse method guard: a recorded payment's type and branch must be a
 * recordable pair. Cash has the single Cash branch; Card carries one of the
 * six card networks.
 */
import * as enums from "restaurant-pos-packages/enums";

const { creditCardEnums, recordablePaymentMethodTypesEnums } = enums;

const CARD_BRANCHES = new Set<string>(creditCardEnums);
const RECORDABLE_TYPES = new Set<string>(recordablePaymentMethodTypesEnums);

export default function validateRecordedPaymentMethod(
  paymentMethodType: string,
  methodBranch: string,
): true | string {
  if (!RECORDABLE_TYPES.has(paymentMethodType)) {
    return `Invalid payment method type: ${paymentMethodType}`;
  }
  if (paymentMethodType === "Cash") {
    return methodBranch === "Cash" ? true : "Invalid cash branch!";
  }
  return CARD_BRANCHES.has(methodBranch)
    ? true
    : `Invalid card network: ${methodBranch}`;
}
