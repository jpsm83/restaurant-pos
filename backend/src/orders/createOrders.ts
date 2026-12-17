import { ClientSession, Types } from "mongoose";
import type { IOrder } from "restaurant-pos-packages/interfaces/IOrder";
import type { ISalesInstance } from "restaurant-pos-packages/interfaces/ISalesInstance";
import Order from "../models/order.ts";
import Batch from "../models/batch.ts";
import SalesInstance from "../models/salesInstance.ts";
import SalesPoint from "../models/salesPoint.ts";
import Reservation from "../models/reservation.ts";
import updateDynamicCountSupplierGood from "../inventories/updateDynamicCountSupplierGood.ts";
import { freezeOrderComponents } from "./freezeOrderComponents.ts";
import { issueUniqueIdentificationCode } from "./issueIdentificationCode.ts";
import { validateOrderLine } from "./validateOrderLine.ts";

const createOrders = async (
  dailyReferenceNumber: string,
  ordersArr: Partial<IOrder>[],
  createdByUserId: Types.ObjectId | undefined,
  createdAsRole: "employee" | "customer" | undefined,
  salesInstanceId: Types.ObjectId,
  businessId: Types.ObjectId,
  session: ClientSession
): Promise<unknown[] | string> => {
  try {
    // Idea doc §5/§6: orders must always validate that the target SalesInstance
    // exists, is not closed, and belongs to the provided businessId.
    // This applies to both employee-served and customer/self-order/delivery flows.
    const salesInstance = (await SalesInstance.findOne({
      _id: salesInstanceId,
      businessId,
    })
      .select("salesInstanceStatus salesPointId")
      .session(session)
      .lean()) as unknown as Pick<
      ISalesInstance,
      "salesInstanceStatus" | "salesPointId"
    > | null;

    if (!salesInstance) {
      return "SalesInstance not found for this business!";
    }

    if (salesInstance.salesInstanceStatus === "Closed") {
      return "SalesInstance is closed!";
    }

    // Ensure the SalesPoint backing the instance also belongs to the business.
    const salesPointOk = await SalesPoint.exists({
      _id: salesInstance.salesPointId,
      businessId,
    }).session(session);

    if (!salesPointOk) {
      return "SalesPoint not found for this business!";
    }

    for (const order of ordersArr) {
      if (!order.businessGoodId) {
        return "businessGoodId is required and must be a valid ObjectId!";
      }
      const lineOk = await validateOrderLine({
        businessId,
        goods: {
          businessGoodId: order.businessGoodId,
          addOns: order.addOns,
          choiceSelections: order.choiceSelections,
        },
        includeDeleted: true,
      });
      if (!lineOk.ok) return lineOk.detail;
    }

    // Freeze each line's price components server-side at this immediate
    // send; any client-supplied components on the line are never stored.
    const frozenComponents = await freezeOrderComponents({
      lines: ordersArr,
      businessId,
      session,
    });

    const ordersToInsert = ordersArr.map((order, index) => ({
      dailyReferenceNumber,
      billingStatus: "Open",
      orderStatus: "Sent",
      createdByUserId: createdByUserId || undefined,
      createdAsRole: createdAsRole || undefined,
      salesInstanceId,
      businessId,
      orderGrossPrice: order.orderGrossPrice,
      orderNetPrice: order.orderNetPrice,
      orderCostPrice: order.orderCostPrice,
      businessGoodId: order.businessGoodId,
      addOns: order.addOns ?? undefined,
      components: frozenComponents[index],
      choiceSelections: order.choiceSelections ?? undefined,
      allergens: order.allergens || undefined,
      promotionApplyed: order.promotionApplyed || undefined,
      comments: order.comments || undefined,
      discountPercentage: order.discountPercentage || undefined,
    }));

    const ordersCreated = await Order.insertMany(ordersToInsert, { session });
    if (!ordersCreated || ordersCreated.length === 0) return "Orders not created!";

    const ordersIdsCreated = ordersCreated.map((order) => order._id);
    const businessGoodsIds = ordersCreated.flatMap((order) => [
      order.businessGoodId,
      ...(order.addOns ?? []),
    ]);

    const updateResult = await updateDynamicCountSupplierGood(
      businessGoodsIds,
      "remove",
      session
    );
    if (updateResult !== true) {
      return "updateDynamicCountSupplierGood failed! Error: " + updateResult;
    }

    // Each createOrders(...) call is one customer batch: a server-issued
    // identification code, one Sent slice, and the orders just inserted.
    // The self-order and delivery journeys still commit immediately; they do
    // not become the staff draft → send path.
    const now = new Date();
    const identificationCode = await issueUniqueIdentificationCode({
      businessId,
      session,
      now,
    });
    if (!identificationCode) {
      return "Could not issue a unique identification code";
    }

    const [batch] = await Batch.create(
      [
        {
          identificationCode,
          businessId,
          salesInstanceId,
          sentByUserId: createdByUserId,
          sentAsRole: createdAsRole,
          sentAt: now,
          slices: [{ fulfilmentStatus: "Sent", setAt: now }],
        },
      ],
      { session },
    );

    const linked = await Order.updateMany(
      { _id: { $in: ordersIdsCreated } },
      { $set: { batchId: batch._id } },
      { session },
    );
    if (linked.modifiedCount !== ordersIdsCreated.length) {
      return "Orders not linked to the batch!";
    }

    const reservation = (await Reservation.findOne({
      salesInstanceId,
      status: { $in: ["Arrived", "Seated", "Confirmed"] },
    })
      .select("_id")
      .session(session)
      .lean()) as unknown as { _id: Types.ObjectId } | null;

    if (reservation) {
      await SalesInstance.updateOne(
        { _id: salesInstanceId, reservationId: { $exists: false } },
        { $set: { reservationId: reservation._id } },
        { session },
      );
      await Reservation.updateOne(
        { _id: reservation._id },
        { $set: { status: "Seated" } },
        { session },
      );
    }

    return ordersCreated;
  } catch (error) {
    return "Create order failed! Error: " + (error instanceof Error ? error.message : String(error));
  }
}

export default createOrders;