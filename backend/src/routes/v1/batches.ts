/**
 * Batches Routes — send a set of draft orders as one batch, and advance that
 * batch's fulfilment slice one step forward.
 *
 * The send body is a strict zod DTO (`sendBatchBodySchema`) limited to the
 * draft order ids; the identification code, fulfilment status, and prices are
 * server-owned and rejected when supplied. The advance body
 * (`advanceFulfilmentBodySchema`) names only the next step (`to`); a
 * client-supplied `fulfilmentStatus` is rejected. Validation happens at the
 * boundary and every error is raised as an `AppError` so the global handler
 * emits RFC 9457 `application/problem+json`.
 */
import type { FastifyPluginAsync } from "fastify";
import mongoose, { Types } from "mongoose";
import Order from "../../models/order.ts";
import Batch from "../../models/batch.ts";
import { withSoftDeleteFilter } from "../../models/softDelete.ts";
import sendBatch from "../../orders/sendBatch.ts";
import advanceFulfilment from "../../orders/advanceFulfilment.ts";
import { createAuthHook } from "../../auth/middleware.ts";
import { requireBusinessLayer } from "../../access/requireBusinessLayer.ts";
import {
  badRequest,
  conflict,
  notFound,
  unauthorized,
} from "../../errors/appError.ts";
import {
  advanceFulfilmentBodySchema,
  batchIdParamsSchema,
  sendBatchBodySchema,
  type AdvanceFulfilmentBody,
  type BatchIdParams,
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

      // Resolve a business for the authorization check from the drafts
      // themselves; `sendBatch` re-checks every order is in that business.
      const scoped = (await Order.findOne(
        withSoftDeleteFilter({ _id: { $in: orderIds } }),
      )
        .select("businessId")
        .lean()) as { businessId: Types.ObjectId } | null;

      if (!scoped) {
        throw notFound("Draft order not found!");
      }
      const businessId = scoped.businessId;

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

  app.post<{ Params: BatchIdParams; Body: AdvanceFulfilmentBody }>(
    "/:batchId/advance",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: batchIdParamsSchema,
        body: advanceFulfilmentBodySchema,
      },
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }

      const batchId = new Types.ObjectId(req.params.batchId);
      const scoped = (await Batch.findOne(withSoftDeleteFilter({ _id: batchId }))
        .select("businessId")
        .lean()) as { businessId: Types.ObjectId } | null;

      if (!scoped) {
        throw notFound("Batch not found!");
      }

      await requireBusinessLayer({
        userId: req.authSession.id,
        businessId: String(scoped.businessId),
        minimumLayer: "employee",
      });

      const result = await advanceFulfilment({
        batchId,
        businessId: scoped.businessId,
        to: req.body.to,
      });

      if (!result.ok) {
        if (result.reason === "not_found") {
          throw notFound("Batch not found!");
        }
        throw conflict(
          "Fulfilment status can only advance to the next status",
        );
      }

      return reply.code(200).send({ batch: result.batch });
    },
  );
};
