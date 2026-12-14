/**
 * The order lifecycle's single source of truth for the Draft vs Sent boundary.
 *
 * A **draft** is uncommitted: freely editable, removable, and it moves no stock
 * and sits in no batch. A **sent** order is committed in a batch and immutable
 * except to a manager. The routes and services both ask this module rather than
 * re-deriving the predicate from the raw `orderStatus` string.
 */
import type { OrderStatus } from "restaurant-pos-packages/enums";

/** An order is a draft when it is uncommitted. */
export const isDraft = (status?: OrderStatus): boolean => status === "Draft";

/**
 * A missing status is a legacy order created before the draft state existed:
 * treat it as `Sent` (already committed).
 */
export const defaultOrderStatus = (status?: OrderStatus): OrderStatus =>
  status ?? "Sent";
