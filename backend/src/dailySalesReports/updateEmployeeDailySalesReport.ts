import { Types } from "mongoose";
import type { IActorDailySalesReport } from "restaurant-pos-packages/interfaces/IDailySalesReport";
import isObjectIdValid from "../utils/isObjectIdValid.ts";

import DailySalesReport from "../models/dailySalesReport.ts";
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
 * Do not call this from normal runtime payment/finalization paths.
 * Runtime flow must use incremental actor updates.
 */
const reconcileEmployeesDailySalesReport = async (
  userIds: Types.ObjectId[],
  dailyReferenceNumber: number,
): Promise<{
  updatedEmployees: IActorDailySalesReport[];
  errors: string[];
}> => {
  try {
    const employeeReports: IActorDailySalesReport[] = [];
    const errors: string[] = [];

    if (isObjectIdValid(userIds) !== true) {
      errors.push("Invalid userIds!");
      return { updatedEmployees: employeeReports, errors };
    }

    if (!dailyReferenceNumber) {
      errors.push("UserIds and dailyReferenceNumber are required!");
      return { updatedEmployees: employeeReports, errors };
    }

    for (const userId of userIds) {
      try {
        const salesInstances = (await SalesInstance.find({
          responsibleByUserId: userId,
          dailyReferenceNumber: dailyReferenceNumber,
        })
          .select("salesInstanceStatus guests")
          .lean()) as SalesInstanceForReport[];

        const orders = await resolveBatchOrders(
          salesInstances.map((instance) => instance._id),
        );

        const report = emptyActorReport(userId);

        applyInstancesToReport(report, salesInstances);
        applyOrdersToReport(report, orders);
        finalizeActorReport(report);

        employeeReports.push(report);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(`Error updating user ${userId}: ${message}`);
      }
    }

    await DailySalesReport.updateOne(
      { dailyReferenceNumber },
      { $set: { employeesDailySalesReport: employeeReports } },
    );

    return { updatedEmployees: employeeReports, errors };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      updatedEmployees: [],
      errors: [`Failed to update employee daily sales reports! ${message}`],
    };
  }
};

export default reconcileEmployeesDailySalesReport;
