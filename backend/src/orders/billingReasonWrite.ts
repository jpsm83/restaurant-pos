/**
 * One resolved operational reason, written onto an order.
 *
 * A selection with no note clears any note already stored. Callers spread
 * `set` into `$set` and `unset` into `$unset`. `audit` is the reason payload
 * for an append-only entry; callers that do not audit ignore it.
 */

export interface BillingReasonSelection {
  code: string;
  note?: string;
}

export interface BillingReasonWrite {
  set: { billingReasonCode: string; billingReasonNote?: string };
  unset: { billingReasonNote?: "" };
  audit: { reasonCode: string; reasonNote?: string };
}

export function billingReasonWrite(
  reason: BillingReasonSelection,
): BillingReasonWrite {
  if (reason.note === undefined) {
    return {
      set: { billingReasonCode: reason.code },
      unset: { billingReasonNote: "" },
      audit: { reasonCode: reason.code },
    };
  }

  return {
    set: {
      billingReasonCode: reason.code,
      billingReasonNote: reason.note,
    },
    unset: {},
    audit: { reasonCode: reason.code, reasonNote: reason.note },
  };
}
