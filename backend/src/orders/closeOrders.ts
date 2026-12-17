import { ClientSession, Types } from "mongoose";
import type { IOrder } from "restaurant-pos-packages/interfaces/IOrder";
import type { ISalesInstance } from "restaurant-pos-packages/interfaces/ISalesInstance";
import type { IPaymentMethod } from "restaurant-pos-packages/interfaces/IPaymentMethod";
import Order from "../models/order.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import SalesInstance from "../models/salesInstance.ts";
import Reservation from "../models/reservation.ts";
import { orderReportLines } from "../dailySalesReports/orderReportLines.ts";
import {
  postOrderOnActorReport,
  readSalesPointType,
} from "../dailySalesReports/postOrderOnActorReport.ts";
import { isIncrementalEngineEnabledForBusiness } from "../dailySalesReports/rolloutControls.ts";
import {
  recordActorUpdateFailure,
  recordActorUpdateSuccess,
  recordIdempotencySkip,
} from "../dailySalesReports/rolloutTelemetry.ts";
import {
  extractedTax,
  loadSettlementTaxContext,
  orderTaxesForSettlement,
  type SettlementTaxContext,
} from "../payments/settlementTax.ts";

const closeOrders = async (
  ordersIdsArr: Types.ObjectId[],
  paymentMethodArr: IPaymentMethod[],
  salesInstanceId: Types.ObjectId,
  session: ClientSession
): Promise<true | string> => {
  try {
    const orders = (await Order.find({
      _id: { $in: ordersIdsArr },
      billingStatus: "Open",
      salesInstanceId,
    })
      .select(
        "_id salesInstanceId billingStatus orderNetPrice orderGrossPrice orderCostPrice dailyReferenceNumber businessId createdByUserId businessGoodId addOns components",
      )
      .session(session)
      .lean()) as unknown as Pick<
      IOrder,
      | "_id"
      | "salesInstanceId"
      | "billingStatus"
      | "orderNetPrice"
      | "orderGrossPrice"
      | "orderCostPrice"
      | "dailyReferenceNumber"
      | "businessId"
      | "createdByUserId"
      | "businessGoodId"
      | "addOns"
      | "components"
    >[] | null;

    if (!orders || orders.length !== ordersIdsArr.length) {
      return "No open orders found!";
    }

    const totalOrderNetPrice = orders
      ? orders.reduce((acc, order) => acc + order.orderNetPrice, 0)
      : 0;
    const totalPaid = paymentMethodArr.reduce(
      (acc, payment) => acc + (payment.methodSalesTotal || 0),
      0
    );

    if (totalPaid < totalOrderNetPrice) {
      return "Total amount paid is lower than the total price of the orders!";
    }

    const totalTips = totalPaid - totalOrderNetPrice;
    let remainingTips = totalTips;

    // Each settled line records the tax drawn out of its final price at
    // the rates reading now, as a snapshot later edits never recompute.
    // The overage tip this path records as orderTips carries its
    // Tip-category tax on the same first line.
    const taxContext: SettlementTaxContext | undefined = orders.length
      ? await loadSettlementTaxContext(
          orders[0].businessId as Types.ObjectId,
          session,
        )
      : undefined;
    const taxByOrderId = taxContext
      ? await orderTaxesForSettlement(orders, taxContext, session)
      : new Map<string, number>();

    const finalizedOrders = orders.map((order, index) => {
      let remainingOrderNetPrice = order.orderNetPrice;
      const orderPaymentMethods: IPaymentMethod[] = [];

      for (const payment of paymentMethodArr) {
        if (payment.methodSalesTotal <= 0) continue;

        const amountToUse = Math.min(
          payment.methodSalesTotal,
          remainingOrderNetPrice
        );

        orderPaymentMethods.push({
          paymentMethodType: payment.paymentMethodType,
          methodBranch: payment.methodBranch,
          methodSalesTotal: amountToUse,
        });

        payment.methodSalesTotal -= amountToUse;
        remainingOrderNetPrice -= amountToUse;

        if (remainingOrderNetPrice === 0) break;
      }

      const updateData: Partial<IOrder> = {
        paymentMethod: orderPaymentMethods,
        billingStatus: "Paid",
        orderTaxAmount: taxByOrderId.get(String(order._id)) ?? 0,
        orderTipTaxAmount:
          index === 0 && taxContext
            ? extractedTax(
                totalTips,
                taxContext.taxConfig.Tip,
                taxContext.currency,
              )
            : 0,
      };

      if (index === 0 && remainingTips > 0) {
        updateData.orderTips = remainingTips;
        remainingTips = 0;
      }

      return { order, updateData };
    });

    const bulkUpdateOrders = finalizedOrders.map(({ order, updateData }) => ({
      updateOne: {
        filter: withSoftDeleteFilter({
          _id: order._id,
          billingStatus: "Open",
        }),
        update: { $set: updateData },
      },
    }));

    const bulkUpdateResult = await Order.bulkWrite(bulkUpdateOrders, {
      session,
    });

    if (bulkUpdateResult.modifiedCount !== orders.length) {
      const skipped = orders.length - bulkUpdateResult.modifiedCount;
      if (skipped > 0) {
        recordIdempotencySkip(skipped, {
          salesInstanceId: String(salesInstanceId),
        });
      }
      return "Failed to update all orders!";
    }

    const salesInstance = (await SalesInstance.findById(salesInstanceId)
      .select("responsibleByUserId reservationId salesPointId")
      .session(session)
      .lean()) as unknown as ISalesInstance | null;

    if (!salesInstance) {
      return "SalesInstance not found!";
    }

    const salesPointType = await readSalesPointType(
      salesInstance.salesPointId as Types.ObjectId | undefined,
      session,
    );

    for (const { order, updateData } of finalizedOrders) {
      if (
        !isIncrementalEngineEnabledForBusiness(order.businessId as Types.ObjectId)
      ) {
        recordIdempotencySkip(1, {
          reason: "incremental_engine_disabled_for_business",
          businessId: String(order.businessId),
        });
        continue;
      }

      const applyResult = await postOrderOnActorReport({
        businessId: order.businessId as Types.ObjectId,
        dailyReferenceNumber: order.dailyReferenceNumber as number,
        userId: order.createdByUserId as Types.ObjectId,
        salesPointType,
        salesPointId: salesInstance.salesPointId as Types.ObjectId | undefined,
        session,
        order: {
          billingStatus: "Paid",
          orderGrossPrice: order.orderGrossPrice,
          orderNetPrice: order.orderNetPrice,
          orderTips: updateData.orderTips,
          orderCostPrice: order.orderCostPrice,
          paymentMethod: updateData.paymentMethod,
          goods: orderReportLines(order, false),
        },
      });

      if (!applyResult.applied) {
        recordActorUpdateFailure({
          reason: applyResult.reason ?? "unknown_reason",
          orderId: String(order._id),
          businessId: String(order.businessId),
        });
        return `Failed to apply actor report update: ${applyResult.reason ?? "unknown reason"}`;
      }
      recordActorUpdateSuccess({
        orderId: String(order._id),
        businessId: String(order.businessId),
      });
    }

    // "All orders paid" reads the Batch form: a sent order belongs to exactly
    // one batch, so the committed set is every order on this tab that carries a
    // batchId. A draft sits in no batch and must not block close. A soft-deleted
    // order is still visible here (this check has to see that row), so a
    // deleted-but-unpaid line keeps the tab open.
    const committedOrders = (await Order.find(
      withSoftDeleteFilter(
        { salesInstanceId, batchId: { $exists: true, $ne: null } },
        true,
      ),
    )
      .select("billingStatus")
      .session(session)
      .lean()) as unknown as { billingStatus?: string }[];

    const allOrdersPaid = committedOrders.every(
      (order) => order.billingStatus === "Paid",
    );

    if (allOrdersPaid) {
      const updatedSalesInstance = await SalesInstance.updateOne(
        { _id: salesInstance._id },
        {
          salesInstanceStatus: "Closed",
          closedAt: new Date(),
          closedByUserId: salesInstance.responsibleByUserId,
        },
        { session }
      );

      if (updatedSalesInstance.modifiedCount !== 1) {
        return "Failed to close sales instance!";
      }

      const reservation = (await Reservation.findOne({
        $or: [{ salesInstanceId: salesInstance._id }, { _id: salesInstance.reservationId }],
      })
        .select("_id status")
        .session(session)
        .lean()) as unknown as { _id: Types.ObjectId; status?: string } | null;

      if (reservation && reservation.status !== "Cancelled" && reservation.status !== "NoShow") {
        await Reservation.updateOne(
          { _id: reservation._id },
          { $set: { status: "Completed" } },
          { session }
        );
      }
    }

    return true;
  } catch (error) {
    return "Close orders failed! Error: " + error;
  }
};

export default closeOrders;