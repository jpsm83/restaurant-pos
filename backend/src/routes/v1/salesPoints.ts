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
 * DELETE soft-deletes a point on the shared soft-delete rail (ADR-0003),
 * freeing its name among active points and retiring the QR identity so the old
 * code cannot open that place; it is refused while a non-Closed staff tab sits
 * on the point. POST `.../reactivate` clears the marker and restores the same
 * record, refused while another active point already holds that name. Manager+
 * authoring reads may include deleted rows with `?includeDeleted=true`.
 *
 * Reintroduces create under ADR-0016's bring-back-on-owning-row instruction.
 * `GET .../sales-points/pos` is the on-duty Service → POS served-open list.
 * Tab handover is a later ticket.
 */
import type { FastifyPluginAsync } from "fastify";
import { Types } from "mongoose";
import {
  createSalesPointBodySchema,
  reactivateSalesPointBodySchema,
  salesPointIdParamsSchema,
  salesPointsByBusinessParamsSchema,
  salesPointsIncludeDeletedQuerySchema,
  servedSalesPointTypeEnums,
  updateSalesPointBodySchema,
  type CreateSalesPointBody,
  type ReactivateSalesPointBody,
  type SalesPointIdParams,
  type SalesPointsByBusinessParams,
  type SalesPointsIncludeDeletedQuery,
  type UpdateSalesPointBody,
} from "restaurant-pos-packages/schemas/salesPoints";

import type { PosSalesPointView } from "restaurant-pos-packages/interfaces/ISalesPoint";

import { KEYED_ATTEMPT, NATURAL_ATTEMPT } from "../../idempotency/attemptRail.ts";
import { createAuthHook } from "../../auth/middleware.ts";
import { requireBusinessLayer } from "../../access/requireBusinessLayer.ts";
import getEffectiveUserRoleAtTime from "../../auth/getEffectiveUserRoleAtTime.ts";
import { badRequest, conflict, forbidden, notFound } from "../../errors/appError.ts";
import SalesInstance from "../../models/salesInstance.ts";
import SalesPoint from "../../models/salesPoint.ts";
import User from "../../models/user.ts";
import {
  clearDeletedById,
  markAsDeletedById,
  withSoftDeleteFilter,
} from "../../models/softDelete.ts";
import { isDuplicateKeyError } from "../../mongo/duplicateKey.ts";
import { issueQrIdentity } from "../../salesPoints/issueQrIdentity.ts";
import {
  serializeSalesPoint,
  type StoredSalesPoint,
} from "../../salesPoints/serializeSalesPoint.ts";

const SALES_POINT_NOT_FOUND = "Sales point not found.";
const NAME_IN_USE =
  "A sales point with this name already exists for this venue.";
const SALES_POINT_HAS_OPEN_TAB =
  "Sales point still has an open staff tab.";

const servedTypes = new Set<string>(servedSalesPointTypeEnums);

export const salesPointsRoutes: FastifyPluginAsync = async (app) => {
  app.get<{
    Params: SalesPointsByBusinessParams;
    Querystring: SalesPointsIncludeDeletedQuery;
  }>(
    "/:businessId/sales-points",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: salesPointsByBusinessParamsSchema,
        querystring: salesPointsIncludeDeletedQuerySchema,
      },
    },
    async (req, reply) => {
      await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "manager",
      });

      // The authoring list is manager+ only, so every caller may ask for
      // deleted rows. Ordinary reads (no flag) stay active-only.
      const includeDeleted = req.query.includeDeleted === true;

      const salesPoints = await SalesPoint.find(
        withSoftDeleteFilter(
          {
            businessId: new Types.ObjectId(req.params.businessId),
          },
          includeDeleted,
        ),
      )
        .sort({ salesPointName: 1, _id: 1 })
        .lean<StoredSalesPoint[]>();

      return reply.code(200).send(salesPoints.map(serializeSalesPoint));
    },
  );

  app.get<{ Params: SalesPointsByBusinessParams }>(
    "/:businessId/sales-points/pos",
    {
      preValidation: [createAuthHook(app)],
      schema: { params: salesPointsByBusinessParamsSchema },
    },
    async (req, reply) => {
      // Only an on-duty member of this venue may open tabs, so only they may
      // see the Service → POS served-open list. A manager or admin on duty
      // resolves to "employee" here too; off-duty and customers are refused.
      const effectiveRole = await getEffectiveUserRoleAtTime({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
      });
      if (effectiveRole !== "employee") {
        throw forbidden(
          "You must be an on-duty employee to open the POS for this venue.",
        );
      }

      const businessObjectId = new Types.ObjectId(req.params.businessId);

      // Served points only: Delivery and Kiosk are never served types, and
      // soft-deleted points have left service, so both are omitted here.
      const points = await SalesPoint.find(
        withSoftDeleteFilter({
          businessId: businessObjectId,
          salesPointType: { $in: servedSalesPointTypeEnums },
        }),
      )
        .sort({ salesPointName: 1, _id: 1 })
        .lean<StoredSalesPoint[]>();

      // Availability is derived, never stored: a point is occupied while a
      // non-Closed staff tab sits on it, available otherwise. The occupied tab
      // also carries its responsible employee so another on-duty employee can
      // request a responsibility handover from the POS.
      const openTabs = await SalesInstance.find(
        withSoftDeleteFilter({
          businessId: businessObjectId,
          openedAsRole: "employee",
          salesInstanceStatus: { $ne: "Closed" },
        }),
      )
        .select("salesPointId responsibleByUserId")
        .populate({
          path: "responsibleByUserId",
          select: "personalDetails.firstName personalDetails.lastName",
          model: User,
        })
        .lean<
          Array<{
            _id: Types.ObjectId;
            salesPointId: Types.ObjectId;
            responsibleByUserId?: {
              _id: Types.ObjectId;
              personalDetails?: {
                firstName?: string;
                lastName?: string;
              };
            } | null;
          }>
        >();
      const openTabsByPoint = new Map(
        openTabs.map((tab) => [String(tab.salesPointId), tab]),
      );

      const view: PosSalesPointView[] = points.map((point) => {
        const openTab = openTabsByPoint.get(String(point._id));
        const responsible = openTab?.responsibleByUserId;
        return {
          id: String(point._id),
          salesPointName: point.salesPointName,
          salesPointType: point.salesPointType ?? "",
          selfOrdering: point.selfOrdering === true,
          available: !openTab,
          ...(openTab && responsible
            ? {
                openTab: {
                  salesInstanceId: String(openTab._id),
                  responsibleByUserId: String(responsible._id),
                  responsibleEmployeeName:
                    [responsible.personalDetails?.firstName, responsible.personalDetails?.lastName]
                      .filter(Boolean)
                      .join(" ")
                      .trim() || undefined,
                },
              }
            : {}),
        };
      });

      return reply.code(200).send(view);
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
      config: KEYED_ATTEMPT,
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
      config: NATURAL_ATTEMPT,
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
      config: KEYED_ATTEMPT,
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

  app.delete<{ Params: SalesPointIdParams }>(
    "/:businessId/sales-points/:salesPointId",
    {
      preValidation: [createAuthHook(app)],
      schema: { params: salesPointIdParamsSchema },
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "manager",
      });

      const businessObjectId = new Types.ObjectId(req.params.businessId);
      const existing = await SalesPoint.findOne(
        withSoftDeleteFilter({
          _id: new Types.ObjectId(req.params.salesPointId),
          businessId: businessObjectId,
        }),
      ).lean<StoredSalesPoint>();
      if (!existing) {
        throw notFound(SALES_POINT_NOT_FOUND);
      }

      // A point carrying a live staff tab cannot be retired. Name the open
      // sitting so the manager knows which tab blocks the delete.
      const openInstance = await SalesInstance.findOne(
        withSoftDeleteFilter({
          businessId: businessObjectId,
          salesPointId: existing._id,
          salesInstanceStatus: { $ne: "Closed" },
        }),
      )
        .select("_id")
        .lean<{ _id: Types.ObjectId }>();
      if (openInstance) {
        throw conflict(SALES_POINT_HAS_OPEN_TAB, [
          { path: "openInstance", message: String(openInstance._id) },
        ]);
      }

      // Mark the row deleted first. A lost race (already deleted by a peer)
      // returns false here and 404s before any QR is touched, so a still-active
      // point never has its live code retired out from under it.
      const deleted = await markAsDeletedById(
        SalesPoint,
        String(existing._id),
        { deletedBy: req.authSession!.id },
      );
      if (!deleted) {
        throw notFound(SALES_POINT_NOT_FOUND);
      }

      // Retire the QR identity on the now-deleted row: a fresh opaque value
      // overwrites the old one, so the previously printed code resolves to
      // nothing, even on an include-deleted authoring read. The explicit
      // `deleted` clause bypasses the active-only read hook.
      await SalesPoint.updateOne(
        { _id: existing._id, deleted: true },
        { $set: { qrCode: issueQrIdentity() } },
      );

      return reply.code(204).send();
    },
  );

  app.post<{
    Params: SalesPointIdParams;
    Body: ReactivateSalesPointBody;
  }>(
    "/:businessId/sales-points/:salesPointId/reactivate",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: salesPointIdParamsSchema,
        body: reactivateSalesPointBodySchema,
      },
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "manager",
      });

      const businessObjectId = new Types.ObjectId(req.params.businessId);
      const existing = await SalesPoint.findOne({
        _id: new Types.ObjectId(req.params.salesPointId),
        businessId: businessObjectId,
        deleted: true,
      })
        .setOptions({ includeDeleted: true })
        .lean<StoredSalesPoint>();
      if (!existing) {
        throw notFound(SALES_POINT_NOT_FOUND);
      }

      const nameTaken = await SalesPoint.findOne(
        withSoftDeleteFilter({
          _id: { $ne: existing._id },
          businessId: businessObjectId,
          salesPointName: existing.salesPointName,
        }),
      )
        .select("_id")
        .lean();
      if (nameTaken) {
        throw conflict(NAME_IN_USE);
      }

      // The partial unique index on {businessId, salesPointName} for active
      // rows is the real guard: a same-name point created between the check
      // above and this clear trips a duplicate-key error, which surfaces as
      // the specified name conflict rather than a 500.
      let cleared: boolean;
      try {
        cleared = await clearDeletedById(SalesPoint, String(existing._id));
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          throw conflict(NAME_IN_USE);
        }
        throw error;
      }
      if (!cleared) {
        throw notFound(SALES_POINT_NOT_FOUND);
      }

      const restored = await SalesPoint.findOne(
        withSoftDeleteFilter({
          _id: existing._id,
          businessId: businessObjectId,
        }),
      ).lean<StoredSalesPoint>();
      if (!restored) {
        throw notFound(SALES_POINT_NOT_FOUND);
      }
      return reply.code(200).send(serializeSalesPoint(restored));
    },
  );
};
