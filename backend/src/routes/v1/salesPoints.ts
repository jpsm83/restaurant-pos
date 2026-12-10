/**
 * Venue-scoped served sales points — manager+ authoring list and create.
 *
 * GET lists active points for one venue (empty array when none). POST creates
 * a served point with a server-issued QR identity. Delivery and Kiosk types
 * are refused by the create DTO. Writes do not record an audit entry or push
 * a live event. Every error is raised as an `AppError` so the global handler
 * emits RFC 9457 `application/problem+json`.
 *
 * Reintroduces create under ADR-0016's bring-back-on-owning-row instruction.
 * Edit, reissue QR, soft-delete, and reactivate are later tickets.
 */
import type { FastifyPluginAsync } from "fastify";
import { Types } from "mongoose";
import {
  createSalesPointBodySchema,
  salesPointsByBusinessParamsSchema,
  type CreateSalesPointBody,
  type SalesPointsByBusinessParams,
} from "restaurant-pos-packages/schemas/salesPoints";

import { createAuthHook } from "../../auth/middleware.ts";
import { requireBusinessLayer } from "../../access/requireBusinessLayer.ts";
import { conflict } from "../../errors/appError.ts";
import SalesPoint from "../../models/salesPoint.ts";
import { withSoftDeleteFilter } from "../../models/softDelete.ts";
import { isDuplicateKeyError } from "../../mongo/duplicateKey.ts";
import { issueQrIdentity } from "../../salesPoints/issueQrIdentity.ts";
import {
  serializeSalesPoint,
  type StoredSalesPoint,
} from "../../salesPoints/serializeSalesPoint.ts";

export const salesPointsRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Params: SalesPointsByBusinessParams }>(
    "/:businessId/sales-points",
    {
      preValidation: [createAuthHook(app)],
      schema: { params: salesPointsByBusinessParamsSchema },
    },
    async (req, reply) => {
      await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "manager",
      });

      const salesPoints = await SalesPoint.find(
        withSoftDeleteFilter({
          businessId: new Types.ObjectId(req.params.businessId),
        }),
      )
        .sort({ salesPointName: 1, _id: 1 })
        .lean<StoredSalesPoint[]>();

      return reply.code(200).send(salesPoints.map(serializeSalesPoint));
    },
  );

  app.post<{
    Params: SalesPointsByBusinessParams;
    Body: CreateSalesPointBody;
  }>(
    "/:businessId/sales-points",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: salesPointsByBusinessParamsSchema,
        body: createSalesPointBodySchema,
      },
    },
    async (req, reply) => {
      await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "manager",
      });

      const businessObjectId = new Types.ObjectId(req.params.businessId);
      const { salesPointName, salesPointType, selfOrdering } = req.body;

      const existing = await SalesPoint.findOne(
        withSoftDeleteFilter({
          businessId: businessObjectId,
          salesPointName,
        }),
      )
        .select("_id")
        .lean();
      if (existing) {
        throw conflict(
          "A sales point with this name already exists for this venue.",
        );
      }

      try {
        const created = await SalesPoint.create({
          businessId: businessObjectId,
          salesPointName,
          salesPointType,
          selfOrdering: selfOrdering ?? false,
          qrCode: issueQrIdentity(),
        });
        return reply
          .code(201)
          .send(serializeSalesPoint(created.toObject() as StoredSalesPoint));
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          throw conflict(
            "A sales point with this name already exists for this venue.",
          );
        }
        throw error;
      }
    },
  );
};
