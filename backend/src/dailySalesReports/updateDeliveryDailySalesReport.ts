import { Types } from "mongoose";
import type { IActorDailySalesReport } from "restaurant-pos-packages/interfaces/IDailySalesReport";

import SalesInstance from "../models/salesInstance.ts";
import {
  applyInstancesToReport,
  applyOrdersToReport,
  emptyActorReport,
  finalizeActorReport,
  resolveBatchOrders,
  type SalesInstanceForReport,
} from "./aggregateBatchOrders.ts";

/**
 * Reconciliation-only helper.
 *
 * Delivery aggregation is stored as a single bucket (same shape as an employee row),
 * but aggregated by `salesPointId` instead of `responsibleByUserId`.
 *
 * Do not call this from normal runtime payment/finalization paths.
 */
const reconcileDeliveryDailySalesReport = async (
  deliverySalesPointId: Types.ObjectId,
  dailyReferenceNumber: number,
): Promise<{
  deliveryDailySalesReport: IActorDailySalesReport;
  errors: string[];
}> => {
  const errors: string[] = [];

  try {
    if (!dailyReferenceNumber) {
      return {
        deliveryDailySalesReport: {
          userId: deliverySalesPointId,
        } as IActorDailySalesReport,
        errors: ["dailyReferenceNumber is required!"],
      };
    }

    // Keep a stable identity for the delivery bucket using delivery salesPoint id.
    const report: IActorDailySalesReport = emptyActorReport(deliverySalesPointId);

    const salesInstances = (await SalesInstance.find({
      salesPointId: deliverySalesPointId,
      dailyReferenceNumber: dailyReferenceNumber,
    })
      .select("salesInstanceStatus guests")
      .lean()) as SalesInstanceForReport[];

    const orders = await resolveBatchOrders(
      salesInstances.map((instance) => instance._id),
    );

    applyInstancesToReport(report, salesInstances);
    applyOrdersToReport(report, orders);
    finalizeActorReport(report);

    return { deliveryDailySalesReport: report, errors };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    errors.push(message);

    return {
      deliveryDailySalesReport: {
        userId: deliverySalesPointId,
      } as IActorDailySalesReport,
      errors,
    };
  }
};

export default reconcileDeliveryDailySalesReport;
