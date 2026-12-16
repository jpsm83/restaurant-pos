/**
 * Post-parse method guard: a recorded payment's type and branch must be a
 * recordable pair. Cash has the single Cash branch; Card carries one of the
 * six card networks.
 */
import * as enums from "restaurant-pos-packages/enums";

const { creditCardEnums } = enums;

const RECORDABLE_METHOD_BRANCHES: Readonly<Record<string, readonly string[]>> =
  {
    Cash: ["Cash"],
    Card: creditCardEnums,
  };

export default function validateRecordedPaymentMethod(
  paymentMethodType: string,
  methodBranch: string,
): true | string {
  const branches = RECORDABLE_METHOD_BRANCHES[paymentMethodType];
  if (!branches) {
    return `Invalid payment method type: ${paymentMethodType}`;
  }
  if (branches.includes(methodBranch)) return true;
  return paymentMethodType === "Cash"
    ? "Invalid cash branch!"
    : `Invalid card network: ${methodBranch}`;
}
