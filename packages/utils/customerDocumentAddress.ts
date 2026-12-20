import type { CustomerBillAddress } from "../interfaces/ICustomerBill.ts";

/** Format a customer document venue address for screen and email display. */
export function formatCustomerBillAddress(
  address: CustomerBillAddress | undefined,
): string {
  if (!address) return "";
  const streetLine = [
    address.street,
    address.buildingNumber,
    address.doorNumber,
  ]
    .filter(Boolean)
    .join(" ");
  const locality = [address.city, address.state, address.postCode]
    .filter(Boolean)
    .join(", ");
  return [streetLine, address.complement, locality, address.country]
    .filter(Boolean)
    .join(" · ");
}
