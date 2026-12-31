import type { Types } from "mongoose";
import type { SalesInstanceStatus } from "restaurant-pos-packages/schemas/salesInstances";
import type { OrderConfirmationFlow } from "../communications/types.ts";
import { conflict } from "../errors/appError.ts";
import SalesInstance from "../models/salesInstance.ts";
import Order from "../models/order.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { batchReferenceForOrders } from "../orders/sittingBill.ts";
import type {
  PaymentAttemptFingerprint,
  PaymentAttemptIdentity,
  StoredSalesInstance,
} from "./salesInstanceRecord.ts";

export type CustomerPaymentAttempt = Pick<
  StoredSalesInstance,
  "paymentAttemptFingerprint"
> & {
  _id: Types.ObjectId;
  salesInstanceStatus?: SalesInstanceStatus;
};

const IN_PROGRESS_MESSAGE: Record<OrderConfirmationFlow, string> = {
  delivery:
    "Delivery payment acceptance is already in progress for this payment attempt.",
  selfOrder:
    "Self-order payment acceptance is already in progress for this payment attempt.",
};

/** Find a customer pay sitting by its server-side attempt identity. */
export async function findCustomerPaymentAttempt(
  attemptIdentity: PaymentAttemptIdentity,
  businessId: string | Types.ObjectId,
): Promise<CustomerPaymentAttempt | null> {
  return SalesInstance.findOne(
    withSoftDeleteFilter(
      {
        paymentId: attemptIdentity,
        businessId,
        openedAsRole: "customer",
      },
      true,
    ),
  )
    .select("_id salesInstanceStatus +paymentAttemptFingerprint")
    .lean<CustomerPaymentAttempt | null>();
}

/** Reject a reused attempt identity whose request fingerprint changed. */
export function assertCustomerPaymentAttemptFingerprint(
  existing: CustomerPaymentAttempt,
  attemptFingerprint: PaymentAttemptFingerprint,
): void {
  if (
    existing.paymentAttemptFingerprint &&
    existing.paymentAttemptFingerprint !== attemptFingerprint
  ) {
    throw conflict("Idempotency-Key was already used with a different request");
  }
}

/**
 * Resolve an already-closed customer pay sitting for the attempt, rejecting a
 * fingerprint mismatch or an attempt still in progress.
 */
export async function resolveExistingCustomerPaymentAttempt(params: {
  attemptIdentity: PaymentAttemptIdentity;
  attemptFingerprint: PaymentAttemptFingerprint;
  businessId: string | Types.ObjectId;
  flow: OrderConfirmationFlow;
}): Promise<CustomerPaymentAttempt | null> {
  const existing = await findCustomerPaymentAttempt(
    params.attemptIdentity,
    params.businessId,
  );
  if (!existing) return null;
  assertCustomerPaymentAttemptFingerprint(existing, params.attemptFingerprint);
  if (existing.salesInstanceStatus !== "Closed") {
    throw conflict(IN_PROGRESS_MESSAGE[params.flow]);
  }
  return existing;
}

/** Resolve an existing attempt after a lost insert race, or null. */
export async function findCustomerPaymentAttemptAfterRace(params: {
  attemptIdentity: PaymentAttemptIdentity;
  attemptFingerprint: PaymentAttemptFingerprint;
  businessId: string | Types.ObjectId;
}): Promise<CustomerPaymentAttempt | null> {
  const existing = await findCustomerPaymentAttempt(
    params.attemptIdentity,
    params.businessId,
  );
  if (existing) {
    assertCustomerPaymentAttemptFingerprint(existing, params.attemptFingerprint);
  }
  return existing;
}

/** Build the customer pay sitting record carrying the attempt identity. */
export function newCustomerPaySalesInstance(params: {
  dailyReferenceNumber: number;
  workDay?: string;
  salesPointId: Types.ObjectId;
  businessId: Types.ObjectId;
  openedByUserId: Types.ObjectId;
  clientName?: string;
  responsibleByUserId?: Types.ObjectId;
  attemptIdentity: PaymentAttemptIdentity;
  attemptFingerprint: PaymentAttemptFingerprint;
}): StoredSalesInstance {
  return {
    dailyReferenceNumber: params.dailyReferenceNumber,
    ...(params.workDay ? { workDay: params.workDay } : {}),
    salesPointId: params.salesPointId,
    guests: 1,
    salesInstanceStatus: "Occupied",
    openedByUserId: params.openedByUserId,
    openedAsRole: "customer",
    businessId: params.businessId,
    clientName: params.clientName,
    ...(params.responsibleByUserId
      ? { responsibleByUserId: params.responsibleByUserId }
      : {}),
    paymentId: params.attemptIdentity,
    paymentAttemptFingerprint: params.attemptFingerprint,
  };
}

/**
 * Durable fallback after the rail's stored outcome expires or a concurrent
 * insert loses the attempt-identity unique index: report the sitting that
 * already holds the identity instead of creating another one.
 */
export async function customerPaymentAlreadyProcessed(params: {
  salesInstanceId: Types.ObjectId;
  flow: OrderConfirmationFlow;
}) {
  const paidOrders = await Order.find({
    salesInstanceId: params.salesInstanceId,
    billingStatus: "Paid",
  })
    .select("orderNetPrice _id")
    .lean<Array<{ _id: Types.ObjectId; orderNetPrice?: number }>>();
  const receipt = await batchReferenceForOrders(
    paidOrders.map((order) => order._id),
  );
  return {
    message:
      params.flow === "delivery"
        ? "Delivery order already processed for this payment."
        : "Self-order already processed for this payment.",
    salesInstanceId: params.salesInstanceId,
    ...receipt,
  };
}
