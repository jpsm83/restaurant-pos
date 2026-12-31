/**
 * Post-commit completion shared by the delivery and self-order pay-to-commit
 * routes: low-stock notification and the fire-and-forget order confirmation.
 */
import type { Types } from "mongoose";
import type { IAddress } from "restaurant-pos-packages/interfaces/IAddress";

import checkLowStockAndNotify from "../inventories/checkLowStockAndNotify.ts";
import sendOrderConfirmation from "../orderConfirmation/sendOrderConfirmation.ts";
import type { TxnRunOutcome } from "../mongo/runTxnWithTransientRetry.ts";
import type { OrderConfirmationFlow } from "../communications/types.ts";
import type { BatchOrderReference } from "../orders/sittingBill.ts";

export interface CompletedCustomerPay {
  responseBody: Record<string, unknown>;
  dailyReferenceNumber: number;
  totalNetPaidAmount: number;
  orderCount: number;
  receipt?: BatchOrderReference;
}

export function respondToCustomerPay(params: {
  outcome: TxnRunOutcome<CompletedCustomerPay>;
  userId: Types.ObjectId;
  businessId: Types.ObjectId;
  flow: OrderConfirmationFlow;
  clientName?: string;
  deliveryAddress?: IAddress;
  idempotencyKey?: string;
}): { statusCode: number; body: unknown } {
  if (params.outcome.type === "http") {
    return {
      statusCode: params.outcome.status,
      body: params.outcome.body,
    };
  }
  const {
    responseBody,
    dailyReferenceNumber,
    totalNetPaidAmount,
    orderCount,
    receipt,
  } = params.outcome.value;

  checkLowStockAndNotify(params.businessId).catch(() => {});
  sendOrderConfirmation(params.userId, params.businessId, {
    dailyReferenceNumber,
    totalNetPaidAmount,
    orderCount,
    orderCode: receipt?.identificationCode,
    flow: params.flow,
    clientName: params.clientName,
    ...(params.deliveryAddress
      ? { deliveryAddress: params.deliveryAddress }
      : {}),
    idempotencyKey: params.idempotencyKey,
  }).catch(() => {});

  return { statusCode: 201, body: responseBody };
}
