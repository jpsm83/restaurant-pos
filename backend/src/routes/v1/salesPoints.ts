/**
 * Venue-scoped served sales points — manager+ authoring list and create.
 *
 * GET lists active points for one venue (empty array when none). POST creates
 * a served point with a server-issued QR identity. Delivery and Kiosk types
 * are refused by the create DTO. Writes do not record an audit entry or push
 * a live event. Every error is raised as an `AppError` so the global handler
 * emits RFC 9457 `application/problem+json`.
 *
 * PATCH edits an active point's name, served type, and Self-ordering flag,
 * keeping the current QR identity. POST `.../reissue-qr` mints a fresh opaque
 * QR identity and overwrites the stored value, so the previous code no longer
 * resolves to the point. Delivery and Kiosk types stay rejected on edit.
 *
 * Reintroduces create under ADR-0016's bring-back-on-owning-row instruction.
 * Soft-delete, reactivate, staff open, and handover are later tickets.
 */
import type { FastifyPluginAsync } from "fastify";
import { Types } from "mongoose";
import {
  createSalesPointBodySchema,
  salesPointIdParamsSchema,
  salesPointsByBusinessParamsSchema,
  servedSalesPointTypeEnums,
  updateSalesPointBodySchema,
  type CreateSalesPointBody,
  type SalesPointIdParams,
  type SalesPointsByBusinessParams,
  type UpdateSalesPointBody,
} from "restaurant-pos-packages/schemas/salesPoints";

import { createAuthHook } from "../../auth/middleware.ts";
import { requireBusinessLayer } from "../../access/requireBusinessLayer.ts";
import { badRequest, conflict, notFound } from "../../errors/appError.ts";
import SalesPoint from "../../models/salesPoint.ts";
import { withSoftDeleteFilter } from "../../models/softDelete.ts";
import { isDuplicateKeyError } from "../../mongo/duplicateKey.ts";
import { issueQrIdentity } from "../../salesPoints/issueQrIdentity.ts";
import {
  serializeSalesPoint,
  type StoredSalesPoint,
} from "../../salesPoints/serializeSalesPoint.ts";

const SALES_POINT_NOT_FOUND = "Sales point not found.";
const NAME_IN_USE =
  "A sales point with this name already exists for this venue.";

const servedTypes = new Set<string>(servedSalesPointTypeEnums);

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
        throw conflict(NAME_IN_USE);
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
          throw conflict(NAME_IN_USE);
        }
        throw error;
      }
    },
  );

  app.patch<{
    Params: SalesPointIdParams;
    Body: UpdateSalesPointBody;
  }>(
    "/:businessId/sales-points/:salesPointId",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: salesPointIdParamsSchema,
        body: updateSalesPointBodySchema,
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

      // Delivery and Kiosk are never served points. The update DTO carries the
      // shared enum for coercion only; the served allow-list is enforced here.
      if (salesPointType !== undefined && !servedTypes.has(salesPointType)) {
        throw badRequest("Request body is invalid", [
          {
            path: "salesPointType",
            message: `salesPointType must be one of: ${servedSalesPointTypeEnums.join(", ")}`,
          },
        ]);
      }

      const existing = await SalesPoint.findOne(
        withSoftDeleteFilter({
          _id: new Types.ObjectId(req.params.salesPointId),
          businessId: businessObjectId,
        }),
      ).lean<StoredSalesPoint>();
      if (!existing) {
        throw notFound(SALES_POINT_NOT_FOUND);
      }

      if (salesPointName !== undefined && salesPointName !== existing.salesPointName) {
        const sibling = await SalesPoint.findOne(
          withSoftDeleteFilter({
            _id: { $ne: existing._id },
            businessId: businessObjectId,
            salesPointName,
          }),
        )
          .select("_id")
          .lean();
        if (sibling) {
          throw conflict(NAME_IN_USE);
        }
      }

      const set: Record<string, unknown> = {};
      if (salesPointName !== undefined) set.salesPointName = salesPointName;
      if (salesPointType !== undefined) set.salesPointType = salesPointType;
      if (selfOrdering !== undefined) set.selfOrdering = selfOrdering;

      try {
        const updated = await SalesPoint.findOneAndUpdate(
          withSoftDeleteFilter({
            _id: existing._id,
            businessId: businessObjectId,
          }),
          { $set: set },
          { returnDocument: "after" },
        ).lean<StoredSalesPoint>();
        if (!updated) {
          throw notFound(SALES_POINT_NOT_FOUND);
        }
        return reply.code(200).send(serializeSalesPoint(updated));
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          throw conflict(NAME_IN_USE);
        }
        throw error;
      }
    },
  );

  app.post<{ Params: SalesPointIdParams }>(
    "/:businessId/sales-points/:salesPointId/reissue-qr",
    {
      preValidation: [createAuthHook(app)],
      schema: { params: salesPointIdParamsSchema },
    },
    async (req, reply) => {
      await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "manager",
      });

      // Overwriting the identity retires the old value: it is stored nowhere
      // else, so the previous code can no longer resolve to this point.
      const updated = await SalesPoint.findOneAndUpdate(
        withSoftDeleteFilter({
          _id: new Types.ObjectId(req.params.salesPointId),
          businessId: new Types.ObjectId(req.params.businessId),
        }),
        { $set: { qrCode: issueQrIdentity() } },
        { returnDocument: "after" },
      ).lean<StoredSalesPoint>();
      if (!updated) {
        throw notFound(SALES_POINT_NOT_FOUND);
      }
      return reply.code(200).send(serializeSalesPoint(updated));
    },
  );
};
