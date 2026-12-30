import type { Types } from "mongoose";
import type { SalesInstanceStatus } from "restaurant-pos-packages/schemas/salesInstances";
import type { OrderConfirmationFlow } from "../communications/types.ts";
import SalesInstance from "../models/salesInstance.ts";
import Order from "../models/order.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { batchReferenceForOrders } from "../orders/sittingBill.ts";
import type {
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
