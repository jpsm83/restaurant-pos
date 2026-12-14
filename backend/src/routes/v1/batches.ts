/**
 * Batches Routes — send a set of draft orders as one batch.
 *
 * The send body is a strict zod DTO (`sendBatchBodySchema`) limited to the
 * draft order ids; the identification code, fulfilment status, and prices are
 * server-owned and rejected when supplied. Validation happens at the boundary
 * and every error is raised as an `AppError` so the global handler emits RFC
 * 9457 `application/problem+json`.
 */
import type { FastifyPluginAsync } from "fastify";
import mongoose, { Types } from "mongoose";
import Order from "../../models/order.ts";
import sendBatch from "../../orders/sendBatch.ts";
import { createAuthHook } from "../../auth/middleware.ts";
import { requireBusinessLayer } from "../../access/requireBusinessLayer.ts";
import {
  badRequest,
  conflict,
  notFound,
  unauthorized,
} from "../../errors/appError.ts";
import {
  sendBatchBodySchema,
  type SendBatchBody,
} from "restaurant-pos-packages/schemas/orders";

export const batchesRoutes: FastifyPluginAsync = async (app) => {
  app.post<{ Body: SendBatchBody }>(
    "/",
    {
      preValidation: [createAuthHook(app)],
      schema: { body: sendBatchBodySchema },
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const sentByUserId = new Types.ObjectId(req.authSession.id);
      const orderIds = req.body.orderIds.map((id) => new Types.ObjectId(id));

      // Resolve the business for the authorization check from the drafts
      // themselves; a cross-business send is refused before any write.
      const scoped = (await Order.find({ _id: { $in: orderIds } })
        .select("businessId")
        .lean()) as { businessId: Types.ObjectId }[];

      if (scoped.length === 0) {
        throw notFound("Draft order not found!");
      }

      const businessIds = new Set(
        scoped.map((order) => String(order.businessId)),
      );
      if (businessIds.size !== 1) {
        throw badRequest("All orders must belong to the same business");
      }
      const businessId = new Types.ObjectId([...businessIds][0]);

      await requireBusinessLayer({
        userId: req.authSession.id,
        businessId: String(businessId),
        minimumLayer: "employee",
      });

      const session = await mongoose.startSession();
      session.startTransaction();
      try {
        const result = await sendBatch({
          orderIds,
          businessId,
          sentByUserId,
          sentAsRole: "employee",
          session,
        });

        if (!result.ok) {
          if (result.reason === "not_found") {
            throw notFound("Draft order not found!");
          }
          if (result.reason === "not_draft") {
            throw conflict("Only draft orders can be sent!");
          }
          throw badRequest(result.detail);
        }

        await session.commitTransaction();
        return reply.code(201).send({
          batch: result.batch,
          orders: result.orders,
        });
      } catch (error) {
        await session.abortTransaction().catch(() => undefined);
        throw error;
      } finally {
        session.endSession();
      }
    },
  );
};
