/**
 * Orders Routes — Order CRUD, draft lifecycle, void, invitation, and listing.
 *
 * Every route declares its body/params/query as a strict zod DTO from
 * `packages/schemas/orders.ts`; validation and sanitization happen at the
 * boundary and every error is raised as an `AppError` so the global handler
 * emits RFC 9457 `application/problem+json`. The business-layer guards and
 * the draft-vs-sent delete branch stay as named post-parse checks.
 */
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { Types } from "mongoose";
import Order from "../../models/order.ts";
import SalesInstance from "../../models/salesInstance.ts";
import User from "../../models/user.ts";
import BusinessGood from "../../models/businessGood.ts";
import SalesPoint from "../../models/salesPoint.ts";
import { runTxnWithTransientRetry } from "../../mongo/runTxnWithTransientRetry.ts";
import cancelSentOrder from "../../orders/cancelOrders.ts";
import createDraftOrder from "../../orders/createDraftOrder.ts";
import editDraftOrder from "../../orders/editDraftOrder.ts";
import removeDraftOrder from "../../orders/removeDraftOrder.ts";
import { defaultOrderStatus, isDraft } from "../../orders/orderLifecycle.ts";
import { throwOrderActProblem } from "../../orders/throwOrderActProblem.ts";
import { toPreparedOrder } from "../../orders/toPreparedOrders.ts";
import { createAuthHook } from "../../auth/middleware.ts";
import { completeAttemptInTransaction } from "../../idempotency/attemptRail.ts";
import { withSoftDeleteFilter } from "../../models/softDelete.ts";
import { requireBusinessLayer } from "../../access/requireBusinessLayer.ts";
import { applyManualDiscount } from "../../orders/applyManualDiscount.ts";
import {
  presentOrdersForCaller,
  sessionUserId,
} from "../../orders/presentBillingReason.ts";
import {
  voidOrInviteSentOrder,
  type VoidOrInviteStatus,
} from "../../orders/voidOrInviteSentOrder.ts";
import {
  badRequest,
  conflict,
  internal,
  notFound,
  unauthorized,
} from "../../errors/appError.ts";
import {
  applyManualDiscountBodySchema,
  createDraftOrderBodySchema,
  voidOrInvitationBodySchema,
  editDraftOrderBodySchema,
  orderIdParamsSchema,
  ordersBySalesInstanceParamsSchema,
  ordersByUserParamsSchema,
  ordersIncludeDeletedQuerySchema,
  type ApplyManualDiscountBody,
  type CreateDraftOrderBody,
  type VoidOrInvitationBody,
  type EditDraftOrderBody,
  type OrderIdParams,
  type OrdersBySalesInstanceParams,
  type OrdersByUserParams,
  type OrdersIncludeDeletedQuery,
} from "restaurant-pos-packages/schemas/orders";
import * as enums from "restaurant-pos-packages/enums";
import {
  OPERATIONAL_REASON_ACTS,
  resolveOperationalReason,
} from "restaurant-pos-packages/operationalReasons";

const ORDER_POPULATE = [
  {
    path: "salesInstanceId",
    select: "salesPointId",
    populate: {
      path: "salesPointId",
      select: "salesPointName",
      model: SalesPoint,
    },
    model: SalesInstance,
  },
  {
    path: "createdByUserId",
    select: "personalDetails.firstName personalDetails.lastName",
    model: User,
  },
  {
    path: "businessGoodId",
    select:
      "name mainCategory subCategory productionTime sellingPrice allergens",
    model: BusinessGood,
  },
  {
    path: "addOns",
    select:
      "name mainCategory subCategory productionTime sellingPrice allergens",
    model: BusinessGood,
  },
];

/**
 * Order write route classes (ADR-0020): creating a draft, corrections, and
 * removal/cancellation are keyed so retries replay the first outcome; draft
 * field edits are natural repeats that keep the key optional.
 */
const KEYED_ATTEMPT = { idempotency: "keyed" } as const;
const NATURAL_ATTEMPT = { idempotency: "natural" } as const;

export const ordersRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Querystring: OrdersIncludeDeletedQuery }>(
    "/",
    { schema: { querystring: ordersIncludeDeletedQuerySchema } },
    async (req, reply) => {
      const { includeDeleted = false } = req.query;
      const orders = await Order.find(withSoftDeleteFilter({}, includeDeleted))
        .select("+billingReasonCode +billingReasonNote")
        .populate(ORDER_POPULATE)
        .lean();

      if (!orders.length) {
        throw notFound("No orders found!");
      }

      return reply.code(200).send(
        await presentOrdersForCaller(orders, sessionUserId(req.authSession)),
      );
    },
  );

  app.post<{ Body: CreateDraftOrderBody }>(
    "/",
    {
      preValidation: [createAuthHook(app)],
      schema: { body: createDraftOrderBodySchema },
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const createdByUserId = new Types.ObjectId(req.authSession.id);

      const {
        salesInstanceId,
        businessId,
        dailyReferenceNumber,
        ...line
      } = req.body;

      const preparedOrder = toPreparedOrder(line);

      await requireBusinessLayer({
        userId: req.authSession.id,
        businessId: String(businessId),
        minimumLayer: "employee",
      });

      const created = await createDraftOrder({
        dailyReferenceNumber,
        order: preparedOrder,
        createdByUserId,
        salesInstanceId: new Types.ObjectId(salesInstanceId),
        businessId: new Types.ObjectId(businessId),
      });

      if (!created.ok) {
        throw badRequest(created.detail);
      }

      return reply.code(201).send(created.order);
    },
  );

  app.get<{ Params: OrderIdParams; Querystring: OrdersIncludeDeletedQuery }>(
    "/:orderId",
    {
      schema: {
        params: orderIdParamsSchema,
        querystring: ordersIncludeDeletedQuerySchema,
      },
    },
    async (req, reply) => {
      const { orderId } = req.params;
      const { includeDeleted = false } = req.query;

      const order = await Order.findOne(
        withSoftDeleteFilter({ _id: orderId }, includeDeleted),
      )
        .select("+billingReasonCode +billingReasonNote")
        .populate(ORDER_POPULATE)
        .lean();

      if (!order) {
        throw notFound("Order not found!");
      }

      const [presented] = await presentOrdersForCaller(
        [order],
        sessionUserId(req.authSession),
      );
      return reply.code(200).send(presented);
    },
  );

  app.patch<{ Params: OrderIdParams; Body: EditDraftOrderBody }>(
    "/:orderId",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: orderIdParamsSchema,
        body: editDraftOrderBodySchema,
      },
      config: NATURAL_ATTEMPT,
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const { orderId } = req.params;

      const existing = (await Order.findOne(
        withSoftDeleteFilter({ _id: orderId }),
      )
        .select("businessId orderStatus")
        .lean()) as {
        businessId: Types.ObjectId;
        orderStatus?: enums.OrderStatus;
      } | null;

      if (!existing) {
        throw notFound("Order not found!");
      }

      await requireBusinessLayer({
        userId: req.authSession.id,
        businessId: String(existing.businessId),
        minimumLayer: "employee",
      });

      const preparedOrder = toPreparedOrder(req.body);

      const result = await editDraftOrder({
        orderId: new Types.ObjectId(orderId),
        order: preparedOrder,
        businessId: existing.businessId,
        orderStatus: defaultOrderStatus(existing.orderStatus),
      });

      if (!result.ok) {
        if (result.reason === "not_found") {
          throw notFound("Order not found!");
        }
        if (result.reason === "not_draft") {
          throw conflict("Only draft orders can be edited!");
        }
        throw badRequest(result.detail);
      }

      return reply.code(200).send(result.order);
    },
  );

  app.patch<{ Params: OrderIdParams; Body: ApplyManualDiscountBody }>(
    "/:orderId/manual-discount",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: orderIdParamsSchema,
        body: applyManualDiscountBodySchema,
      },
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const actorUserId = req.authSession.id;

      const resolution = resolveOperationalReason(
        OPERATIONAL_REASON_ACTS.MANUAL_DISCOUNT,
        req.body.reasonCode,
        req.body.reasonNote,
      );
      if (!resolution.success) {
        throw badRequest(resolution.error);
      }

      const { orderId } = req.params;
      const existing = (await Order.findOne(withSoftDeleteFilter({ _id: orderId }))
        .select("businessId")
        .lean()) as { businessId: Types.ObjectId } | null;

      if (!existing) {
        throw notFound("Order not found!");
      }

      await requireBusinessLayer({
        userId: req.authSession.id,
        businessId: String(existing.businessId),
        minimumLayer: "manager",
      });

      const applied = await runTxnWithTransientRetry(async (session) => {
        const result = await applyManualDiscount({
          orderId,
          actorUserId,
          discountPercentage: req.body.discountPercentage,
          reasonCode: resolution.code,
          reasonNote: resolution.note,
          session,
        });

        if (!result.ok) {
          if (result.reason === "not_found") {
            throw notFound("Order not found!");
          }
          if (result.reason === "not_open") {
            throw conflict("Only an open order can take a manual discount");
          }
          if (result.reason === "day_closed") {
            throw conflict("Reopen the work day before changing this bill");
          }
          throw internal("Failed to append the manual-discount audit entry");
        }

        const responseBody = {
          discountPercentage: result.discountPercentage,
          orderNetPrice: result.orderNetPrice,
        };
        await completeAttemptInTransaction(req, session, {
          statusCode: 200,
          body: responseBody,
        });
        return { type: "commit" as const, value: responseBody };
      });

      return reply.code(200).send(applied.value);
    },
  );

  const voidOrInvite =
    (finalStatus: VoidOrInviteStatus) =>
    async (
      req: FastifyRequest<{ Params: OrderIdParams; Body: VoidOrInvitationBody }>,
      reply: FastifyReply,
    ) => {
      if (!req.authSession || req.authSession.type !== "user" || !req.authSession.id) {
        throw unauthorized("Unauthorized");
      }
      const actorUserId = req.authSession.id;

      const act =
        finalStatus === "Void"
          ? OPERATIONAL_REASON_ACTS.VOID
          : OPERATIONAL_REASON_ACTS.INVITATION;
      const resolution = resolveOperationalReason(
        act,
        req.body.reasonCode,
        req.body.reasonNote,
      );
      if (!resolution.success) {
        throw badRequest(resolution.error);
      }

      const { orderId } = req.params;
      const existing = (await Order.findOne(withSoftDeleteFilter({ _id: orderId }))
        .select("businessId")
        .lean()) as { businessId: Types.ObjectId } | null;

      if (!existing) {
        throw notFound("Order not found!");
      }

      await requireBusinessLayer({
        userId: req.authSession.id,
        businessId: String(existing.businessId),
        minimumLayer: "manager",
      });

      const applied = await runTxnWithTransientRetry(async (session) => {
        const result = await voidOrInviteSentOrder({
          orderId,
          actorUserId,
          finalStatus,
          reasonCode: resolution.code,
          reasonNote: resolution.note,
          session,
        });

        if (!result.ok) {
          throwOrderActProblem("voidOrInvite", result);
        }

        const responseBody = {
          billingStatus: result.billingStatus,
          billingReasonCode: resolution.code,
          ...(resolution.note ? { billingReasonNote: resolution.note } : {}),
        };
        await completeAttemptInTransaction(req, session, {
          statusCode: 200,
          body: responseBody,
        });
        return { type: "commit" as const, value: responseBody };
      });

      return reply.code(200).send(applied.value);
    };

  app.patch<{ Params: OrderIdParams; Body: VoidOrInvitationBody }>(
    "/:orderId/void",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: orderIdParamsSchema,
        body: voidOrInvitationBodySchema,
      },
      config: KEYED_ATTEMPT,
    },
    voidOrInvite("Void"),
  );

  app.patch<{ Params: OrderIdParams; Body: VoidOrInvitationBody }>(
    "/:orderId/invitation",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: orderIdParamsSchema,
        body: voidOrInvitationBodySchema,
      },
      config: KEYED_ATTEMPT,
    },
    voidOrInvite("Invitation"),
  );

  app.delete<{ Params: OrderIdParams }>(
    "/:orderId",
    {
      preValidation: [createAuthHook(app)],
      schema: { params: orderIdParamsSchema },
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      const { orderId } = req.params;

      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized(
          "Unauthorized; userId from session is required to remove or cancel orders!",
        );
      }
      const orderDoc = (await Order.findById(orderId)
        .select("businessId orderStatus")
        .lean()) as {
        businessId: Types.ObjectId;
        orderStatus?: enums.OrderStatus;
      } | null;

      if (!orderDoc) {
        throw notFound("Order not found!");
      }

      const businessId = orderDoc.businessId;

      // A draft was never committed: removing it leaves nothing behind (no
      // stock to restore, no batch). Any staff member of the business may
      // remove a draft (there is no per-user ownership on the tab).
      if (isDraft(orderDoc.orderStatus)) {
        await requireBusinessLayer({
          userId: req.authSession.id,
          businessId: String(businessId),
          minimumLayer: "employee",
        });

        const removed = await removeDraftOrder(new Types.ObjectId(orderId));
        if (!removed.ok) {
          throw notFound("Draft order not found!");
        }

        return reply.code(204).send();
      }

      // A sent order is cancelled by a manager: stock returns, the line leaves
      // the bill, and the document is erased. No reason is required.
      await requireBusinessLayer({
        userId: req.authSession.id,
        businessId: String(businessId),
        minimumLayer: "manager",
      });

      await runTxnWithTransientRetry(async (session) => {
        const cancelled = await cancelSentOrder({
          orderId,
          session,
        });

        if (!cancelled.ok) {
          throwOrderActProblem("cancel", cancelled);
        }

        await completeAttemptInTransaction(req, session, {
          statusCode: 204,
          body: undefined,
        });
        return { type: "commit" as const, value: undefined };
      });

      return reply.code(204).send();
    },
  );

  app.get<{
    Params: OrdersBySalesInstanceParams;
    Querystring: OrdersIncludeDeletedQuery;
  }>(
    "/salesInstance/:salesInstanceId",
    {
      schema: {
        params: ordersBySalesInstanceParamsSchema,
        querystring: ordersIncludeDeletedQuerySchema,
      },
    },
    async (req, reply) => {
      const { salesInstanceId } = req.params;
      const { includeDeleted = false } = req.query;

      const orders = await Order.find(
        withSoftDeleteFilter({ salesInstanceId }, includeDeleted),
      )
        .select("+billingReasonCode +billingReasonNote")
        .populate(ORDER_POPULATE)
        .lean();

      if (!orders.length) {
        throw notFound("No orders found!");
      }

      return reply.code(200).send(
        await presentOrdersForCaller(orders, sessionUserId(req.authSession)),
      );
    },
  );

  app.get<{
    Params: OrdersByUserParams;
    Querystring: OrdersIncludeDeletedQuery;
  }>(
    "/user/:userId",
    {
      schema: {
        params: ordersByUserParamsSchema,
        querystring: ordersIncludeDeletedQuerySchema,
      },
    },
    async (req, reply) => {
      const { userId } = req.params;
      const { includeDeleted = false } = req.query;

      const orders = await Order.find(
        withSoftDeleteFilter({ createdByUserId: userId }, includeDeleted),
      )
        .select("+billingReasonCode +billingReasonNote")
        .populate(ORDER_POPULATE)
        .lean();

      if (!orders.length) {
        throw notFound("No orders found!");
      }

      return reply.code(200).send(
        await presentOrdersForCaller(orders, sessionUserId(req.authSession)),
      );
    },
  );
};
