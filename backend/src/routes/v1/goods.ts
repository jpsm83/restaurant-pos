/**
 * Venue-scoped business goods — list, create, read, edit, 86 mark/clear,
 * soft-delete, and reactivate.
 *
 * GET is available to any venue member or Owner. POST and PATCH are
 * manager-or-above, including Owner access. Mark/clear require the
 * `markClearManualUnavailability` capability. DELETE and reactivate are
 * manager-or-above. Writes accept JSON or multipart (images on the multipart
 * rail). Writes do not record an audit entry or push a live event. Every error
 * is raised as an `AppError` so the global handler emits RFC 9457
 * `application/problem+json`.
 */
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { Types } from "mongoose";
import type { AccessCapabilityKey, AccessLayer } from "restaurant-pos-packages/access";
import type { ISubcategory } from "restaurant-pos-packages/interfaces/ISubcategory";
import {
  businessGoodDetailQuerySchema,
  businessGoodIdParamsSchema,
  businessGoodsByBusinessParamsSchema,
  businessGoodsListQuerySchema,
  createBusinessGoodBodySchema,
  reactivateBusinessGoodBodySchema,
  taxInclusiveSellingPriceSchema,
  updateBusinessGoodBodySchema,
  type BusinessGoodDetailQuery,
  type BusinessGoodIdParams,
  type BusinessGoodsByBusinessParams,
  type BusinessGoodsListQuery,
  type CreateBusinessGoodBody,
  type UpdateBusinessGoodBody,
} from "restaurant-pos-packages/schemas/businessGood";

import { createAuthHook } from "../../auth/middleware.ts";
import {
  resolveEffectiveAccess,
  type EffectiveAccess,
} from "../../access/resolveEffectiveAccess.ts";
import { requireBusinessLayer } from "../../access/requireBusinessLayer.ts";
import {
  choiceGroupsInOrder,
  loadChoiceGroupMap,
  resolveChoiceGroupAssignment,
} from "../../businessGoods/choiceGroups.ts";
import {
  imagesFromLegacyUrls,
  resolveCreateImages,
  resolveEditImages,
  type StoredGoodImage,
} from "../../businessGoods/goodImages.ts";
import {
  autoClearManualUnavailableIfStale,
  businessLocalWorkDay,
  clearManualUnavailable,
  markManualUnavailable,
  type ManualUnavailabilityWrite,
} from "../../businessGoods/manualUnavailability.ts";
import {
  hydrateLegacyGood,
  isManagerOrAbove,
  loadSubcategoryMap,
  projectGood,
  type StoredBusinessGood,
} from "../../businessGoods/readBusinessGood.ts";
import {
  AppError,
  badRequest,
  conflict,
  forbidden,
  notFound,
} from "../../errors/appError.ts";
import Business from "../../models/business.ts";
import BusinessGood from "../../models/businessGood.ts";
import Order from "../../models/order.ts";
import Subcategory from "../../models/subcategory.ts";
import {
  markAsDeletedById,
  withSoftDeleteFilter,
} from "../../models/softDelete.ts";
import { isDuplicateKeyError } from "../../mongo/duplicateKey.ts";
import {
  parseMultipart,
  validateFields,
  type MultipartFile,
} from "../../schemas/multipart.ts";

const MARK_CLEAR_CAPABILITY: AccessCapabilityKey =
  "markClearManualUnavailability";

async function requireMarkClearCapability(
  userId: string,
  businessId: string,
): Promise<EffectiveAccess> {
  const access = await resolveEffectiveAccess({ userId, businessId });
  if (!access?.capabilities.includes(MARK_CLEAR_CAPABILITY)) {
    throw forbidden("Forbidden");
  }
  return access;
}

async function loadVenueGood(
  businessId: string,
  businessGoodId: string,
): Promise<StoredBusinessGood> {
  const doc = await BusinessGood.findOne({
    _id: businessGoodId,
    businessId,
  }).lean<StoredBusinessGood | null>();
  if (!doc) {
    throw notFound("Business good not found!");
  }
  return hydrateLegacyGood(doc);
}

async function applyManualUnavailabilityWrite(
  doc: StoredBusinessGood,
  write: ManualUnavailabilityWrite,
): Promise<StoredBusinessGood> {
  if (!write.$set && !write.$unset) {
    return doc;
  }
  const update: Record<string, unknown> = {};
  if (write.$set) update.$set = write.$set;
  if (write.$unset) update.$unset = write.$unset;
  const updated = await BusinessGood.findOneAndUpdate(
    { _id: doc._id, businessId: doc.businessId },
    update,
    { returnDocument: "after" },
  ).lean<StoredBusinessGood | null>();
  if (!updated) {
    throw notFound("Business good not found!");
  }
  return updated;
}

async function loadVenueTimezone(businessId: string): Promise<unknown> {
  const business = await Business.findById(businessId)
    .select("timezone")
    .lean<{ timezone?: string } | null>();
  if (!business) {
    throw forbidden("Forbidden");
  }
  return business.timezone;
}

/** Hydrate legacy fields, then persist work-day auto-clear when stamped and stale. */
async function prepareGoodForRead(
  doc: StoredBusinessGood,
  storedTimezone: unknown,
  now: Date = new Date(),
): Promise<StoredBusinessGood> {
  const hydrated = await hydrateLegacyGood(doc);
  const write = autoClearManualUnavailableIfStale(
    hydrated,
    businessLocalWorkDay(now, storedTimezone),
  );
  if (!write) {
    return hydrated;
  }
  return applyManualUnavailabilityWrite(hydrated, write);
}

async function projectVenueGood(
  doc: StoredBusinessGood,
  manager: boolean,
) {
  const nodes = await loadSubcategoryMap([doc.subcategoryId]);
  const choiceGroups = await loadChoiceGroupMap(doc.choiceGroupIds ?? []);
  return projectGood(
    doc,
    nodes.get(String(doc.subcategoryId ?? "")),
    manager,
    choiceGroupsInOrder(doc.choiceGroupIds, choiceGroups),
  );
}

function isMultipartRequest(req: FastifyRequest): boolean {
  return String(req.headers["content-type"] ?? "").includes(
    "multipart/form-data",
  );
}

async function loadVenueSubcategory(
  businessId: string,
  subcategoryId: string,
  mainCategory: string,
): Promise<ISubcategory & { _id: Types.ObjectId }> {
  const node = await Subcategory.findOne(
    withSoftDeleteFilter({
      _id: new Types.ObjectId(subcategoryId),
      businessId: new Types.ObjectId(businessId),
    }),
  ).lean<ISubcategory & { _id: Types.ObjectId }>();
  if (!node) {
    throw badRequest("Subcategory not found in this venue.", [
      { path: "subcategoryId", message: "Subcategory not found in this venue." },
    ]);
  }
  if (node.mainCategory !== mainCategory) {
    throw badRequest("Subcategory must match the good's main category.", [
      {
        path: "subcategoryId",
        message: "Subcategory must match the good's main category.",
      },
    ]);
  }
  return node;
}

async function parseCreateBody(req: FastifyRequest): Promise<{
  fields: CreateBusinessGoodBody;
  files: MultipartFile[];
}> {
  if (isMultipartRequest(req)) {
    const parsed = await parseMultipart(req, createBusinessGoodBodySchema);
    return { fields: parsed.fields, files: parsed.files };
  }
  return {
    fields: validateFields(req.body, createBusinessGoodBodySchema),
    files: [],
  };
}

async function parseUpdateBody(req: FastifyRequest): Promise<{
  fields: UpdateBusinessGoodBody;
  files: MultipartFile[];
  submittedFields: string[];
}> {
  if (isMultipartRequest(req)) {
    const parsed = await parseMultipart(req, updateBusinessGoodBodySchema);
    return {
      fields: parsed.fields,
      files: parsed.files,
      submittedFields: parsed.submittedFields,
    };
  }
  const body =
    req.body && typeof req.body === "object"
      ? (req.body as Record<string, unknown>)
      : {};
  return {
    fields: validateFields(req.body, updateBusinessGoodBodySchema),
    files: [],
    submittedFields: Object.keys(body),
  };
}

export const goodsRoutes: FastifyPluginAsync = async (app) => {
  app.get<{
    Params: BusinessGoodsByBusinessParams;
    Querystring: BusinessGoodsListQuery;
  }>(
    "/:businessId/goods",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: businessGoodsByBusinessParamsSchema,
        querystring: businessGoodsListQuerySchema,
      },
    },
    async (req, reply) => {
      const access = await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "employee",
      });
      const manager = isManagerOrAbove(access.effectiveLayer as AccessLayer);
      if (!manager && req.query.includeDeleted !== undefined) {
        throw forbidden("Forbidden");
      }

      const includeDeleted = manager && req.query.includeDeleted === true;
      const filter: Record<string, unknown> = {
        businessId: req.params.businessId,
      };
      if (!manager) {
        filter.onMenu = true;
      }
      if (req.query.addOn !== undefined) {
        filter.addOn = req.query.addOn;
      }

      const docs = await BusinessGood.find(
        withSoftDeleteFilter(filter, includeDeleted),
      )
        .sort({ name: 1, _id: 1 })
        .lean<StoredBusinessGood[]>();

      const storedTimezone = await loadVenueTimezone(req.params.businessId);
      const prepared = await Promise.all(
        docs.map((doc) => prepareGoodForRead(doc, storedTimezone)),
      );
      const nodes = await loadSubcategoryMap(
        prepared.map((doc) => doc.subcategoryId),
      );
      const choiceGroups = await loadChoiceGroupMap(
        prepared.flatMap((doc) => doc.choiceGroupIds ?? []),
      );
      const body = prepared.map((doc) =>
        projectGood(
          doc,
          nodes.get(String(doc.subcategoryId ?? "")),
          manager,
          choiceGroupsInOrder(doc.choiceGroupIds, choiceGroups),
        ),
      );
      return reply.code(200).send(body);
    },
  );

  app.post<{
    Params: BusinessGoodsByBusinessParams;
  }>(
    "/:businessId/goods",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: businessGoodsByBusinessParamsSchema,
      },
    },
    async (req, reply) => {
      await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "manager",
      });

      const { fields: createBody, files } = await parseCreateBody(req);
      const business = await Business.findById(req.params.businessId)
        .select("currencyTrade")
        .lean<{ currencyTrade: string }>();
      if (!business) {
        throw forbidden("Forbidden");
      }

      const price = taxInclusiveSellingPriceSchema(
        business.currencyTrade,
      ).safeParse(createBody.sellingPrice);
      if (!price.success) {
        throw badRequest("Invalid request", [
          {
            path: "sellingPrice",
            message: "Selling price must match the currency minor unit!",
          },
        ]);
      }

      const node = await loadVenueSubcategory(
        req.params.businessId,
        createBody.subcategoryId,
        createBody.mainCategory,
      );

      const images = await resolveCreateImages({
        businessId: req.params.businessId,
        files,
      });
      const choiceGroupIds = await resolveChoiceGroupAssignment(
        req.params.businessId,
        createBody.choiceGroupIds,
      );
      const choiceGroupViews = choiceGroupsInOrder(
        choiceGroupIds,
        await loadChoiceGroupMap(choiceGroupIds),
      );

      try {
        const created = await BusinessGood.create({
          businessId: new Types.ObjectId(req.params.businessId),
          name: createBody.name,
          keyword: createBody.keyword,
          mainCategory: createBody.mainCategory,
          subcategoryId: node._id,
          taxCategory: createBody.taxCategory,
          sellingPrice: price.data,
          preparationTime: createBody.preparationTime,
          onMenu: createBody.onMenu,
          addOn: createBody.addOn,
          availability: "Available",
          available: true,
          ingredients: [],
          choiceGroupIds,
          ...(createBody.description !== undefined
            ? { description: createBody.description }
            : {}),
          ...(images !== undefined ? { images } : {}),
        });
        const stored = created.toObject() as StoredBusinessGood;
        return reply
          .code(201)
          .send(projectGood(stored, node, true, choiceGroupViews));
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          throw conflict(
            "A business good with this name already exists at this venue.",
          );
        }
        throw error;
      }
    },
  );

  app.patch<{
    Params: BusinessGoodIdParams;
  }>(
    "/:businessId/goods/:businessGoodId",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: businessGoodIdParamsSchema,
      },
    },
    async (req, reply) => {
      await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "manager",
      });

      const {
        fields: updateBody,
        files,
        submittedFields,
      } = await parseUpdateBody(req);
      const business = await Business.findById(req.params.businessId)
        .select("currencyTrade")
        .lean<{ currencyTrade: string }>();
      if (!business) {
        throw forbidden("Forbidden");
      }

      const price = taxInclusiveSellingPriceSchema(
        business.currencyTrade,
      ).safeParse(updateBody.sellingPrice);
      if (!price.success) {
        throw badRequest("Invalid request", [
          {
            path: "sellingPrice",
            message: "Selling price must match the currency minor unit!",
          },
        ]);
      }

      const existing = await BusinessGood.findOne({
        _id: req.params.businessGoodId,
        businessId: req.params.businessId,
      }).lean<StoredBusinessGood | null>();
      if (!existing) {
        throw notFound("Business good not found!");
      }

      const node = await loadVenueSubcategory(
        req.params.businessId,
        updateBody.subcategoryId,
        updateBody.mainCategory,
      );

      // Image keep/replace uses in-memory legacy URL hydration only. Do not
      // persist availability/prep-time hydration on edit — reads own that.
      const storedImages =
        (existing.images as StoredGoodImage[] | undefined)?.length
          ? (existing.images as StoredGoodImage[])
          : imagesFromLegacyUrls(existing.imagesUrl);

      const imageIdsSubmitted = submittedFields.includes("imageIds");
      const nextImages = await resolveEditImages({
        businessId: req.params.businessId,
        businessGoodId: req.params.businessGoodId,
        stored: storedImages,
        imageIds: updateBody.imageIds,
        imageIdsSubmitted,
        files,
      });

      // Settable fields are replaced, including ordered choice-group
      // assignment. Availability and composition stay as stored. Images change
      // only when imageIds was submitted. A failed save changes nothing.
      const choiceGroupIds = await resolveChoiceGroupAssignment(
        req.params.businessId,
        updateBody.choiceGroupIds,
      );
      const choiceGroupViews = choiceGroupsInOrder(
        choiceGroupIds,
        await loadChoiceGroupMap(choiceGroupIds),
      );

      const set: Record<string, unknown> = {
        name: updateBody.name,
        keyword: updateBody.keyword,
        mainCategory: updateBody.mainCategory,
        subcategoryId: node._id,
        taxCategory: updateBody.taxCategory,
        sellingPrice: price.data,
        preparationTime: updateBody.preparationTime,
        onMenu: updateBody.onMenu,
        addOn: updateBody.addOn,
        choiceGroupIds,
      };
      const update: Record<string, unknown> = {};
      const unset: Record<string, ""> = {};
      if (updateBody.description !== undefined) {
        set.description = updateBody.description;
      } else {
        unset.description = "";
      }
      if (nextImages !== undefined) {
        set.images = nextImages;
        unset.imagesUrl = "";
      }
      update.$set = set;
      if (Object.keys(unset).length > 0) {
        update.$unset = unset;
      }

      try {
        const updated = await BusinessGood.findOneAndUpdate(
          { _id: existing._id, businessId: existing.businessId },
          update,
          { returnDocument: "after" },
        ).lean<StoredBusinessGood | null>();
        if (!updated) {
          throw notFound("Business good not found!");
        }
        return reply
          .code(200)
          .send(projectGood(updated, node, true, choiceGroupViews));
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          throw conflict(
            "A business good with this name already exists at this venue.",
          );
        }
        throw error;
      }
    },
  );

  app.get<{
    Params: BusinessGoodIdParams;
    Querystring: BusinessGoodDetailQuery;
  }>(
    "/:businessId/goods/:businessGoodId",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: businessGoodIdParamsSchema,
        querystring: businessGoodDetailQuerySchema,
      },
    },
    async (req, reply) => {
      const access = await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "employee",
      });
      const manager = isManagerOrAbove(access.effectiveLayer as AccessLayer);
      if (!manager && req.query.includeDeleted !== undefined) {
        throw forbidden("Forbidden");
      }

      const includeDeleted = manager && req.query.includeDeleted === true;
      const doc = await BusinessGood.findOne(
        withSoftDeleteFilter(
          {
            _id: req.params.businessGoodId,
            businessId: req.params.businessId,
          },
          includeDeleted,
        ),
      ).lean<StoredBusinessGood | null>();

      if (!doc) {
        throw notFound("Business good not found!");
      }
      if (!manager && doc.onMenu !== true) {
        throw notFound("Business good not found!");
      }

      const storedTimezone = await loadVenueTimezone(req.params.businessId);
      const prepared = await prepareGoodForRead(doc, storedTimezone);
      const nodes = await loadSubcategoryMap([prepared.subcategoryId]);
      const choiceGroups = await loadChoiceGroupMap(
        prepared.choiceGroupIds ?? [],
      );
      return reply.code(200).send(
        projectGood(
          prepared,
          nodes.get(String(prepared.subcategoryId ?? "")),
          manager,
          choiceGroupsInOrder(prepared.choiceGroupIds, choiceGroups),
        ),
      );
    },
  );

  app.post<{
    Params: BusinessGoodIdParams;
  }>(
    "/:businessId/goods/:businessGoodId/mark-unavailable",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: businessGoodIdParamsSchema,
      },
    },
    async (req, reply) => {
      const access = await requireMarkClearCapability(
        req.authSession!.id,
        req.params.businessId,
      );
      const storedTimezone = await loadVenueTimezone(req.params.businessId);
      const existing = await loadVenueGood(
        req.params.businessId,
        req.params.businessGoodId,
      );
      const workDay = businessLocalWorkDay(new Date(), storedTimezone);
      const updated = await applyManualUnavailabilityWrite(
        existing,
        markManualUnavailable(existing, workDay),
      );
      return reply
        .code(200)
        .send(
          await projectVenueGood(
            updated,
            isManagerOrAbove(access.effectiveLayer as AccessLayer),
          ),
        );
    },
  );

  app.post<{
    Params: BusinessGoodIdParams;
  }>(
    "/:businessId/goods/:businessGoodId/clear-unavailable",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: businessGoodIdParamsSchema,
      },
    },
    async (req, reply) => {
      const access = await requireMarkClearCapability(
        req.authSession!.id,
        req.params.businessId,
      );

      const existing = await loadVenueGood(
        req.params.businessId,
        req.params.businessGoodId,
      );
      const updated = await applyManualUnavailabilityWrite(
        existing,
        clearManualUnavailable(existing),
      );
      return reply
        .code(200)
        .send(
          await projectVenueGood(
            updated,
            isManagerOrAbove(access.effectiveLayer as AccessLayer),
          ),
        );
    },
  );

  app.delete<{ Params: BusinessGoodIdParams }>(
    "/:businessId/goods/:businessGoodId",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: businessGoodIdParamsSchema,
      },
    },
    async (req, reply) => {
      await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "manager",
      });

      const existing = await loadVenueGood(
        req.params.businessId,
        req.params.businessGoodId,
      );

      const openOrder = await Order.findOne(
        withSoftDeleteFilter({
          businessId: existing.businessId,
          billingStatus: "Open",
          $or: [
            { businessGoodId: existing._id },
            { addOns: existing._id },
          ],
        }),
      )
        .select("_id")
        .lean();
      if (openOrder) {
        throw conflict("Business good is still used by an open order.", [
          { path: "openOrder", message: "Open order" },
        ]);
      }

      const setMenus = await BusinessGood.find(
        withSoftDeleteFilter({
          businessId: existing.businessId,
          setMenuIds: existing._id,
        }),
      )
        .select("name")
        .lean<Array<{ name: string }>>();
      if (setMenus.length > 0) {
        throw conflict("Business good is still a set-menu member.", [
          ...setMenus.map((menu) => ({
            path: "setMenu",
            message: menu.name,
          })),
        ]);
      }

      const deleted = await markAsDeletedById(
        BusinessGood,
        String(existing._id),
        { deletedBy: req.authSession!.id },
      );
      if (!deleted) {
        throw notFound("Business good not found!");
      }
      return reply.code(204).send();
    },
  );

  app.post<{ Params: BusinessGoodIdParams }>(
    "/:businessId/goods/:businessGoodId/reactivate",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: businessGoodIdParamsSchema,
        body: reactivateBusinessGoodBodySchema,
      },
    },
    async (req, reply) => {
      await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "manager",
      });

      const existing = await BusinessGood.findOne({
        _id: req.params.businessGoodId,
        businessId: req.params.businessId,
        deleted: true,
      })
        .setOptions({ includeDeleted: true })
        .lean<StoredBusinessGood | null>();
      if (!existing) {
        throw notFound("Business good not found!");
      }

      const nameTaken = await BusinessGood.findOne(
        withSoftDeleteFilter({
          businessId: existing.businessId,
          name: existing.name,
          _id: { $ne: existing._id },
        }),
      )
        .select("_id")
        .lean();
      if (nameTaken) {
        throw conflict(
          "A business good with this name already exists at this venue.",
        );
      }

      try {
        const result = await BusinessGood.updateOne(
          {
            _id: existing._id,
            businessId: existing.businessId,
            deleted: true,
          },
          {
            $set: { deleted: false },
            $unset: { deletedAt: "", deletedBy: "" },
          },
        ).setOptions({ includeDeleted: true });
        if (result.modifiedCount !== 1) {
          throw notFound("Business good not found!");
        }
      } catch (error) {
        if (error instanceof AppError) {
          throw error;
        }
        if (isDuplicateKeyError(error)) {
          throw conflict(
            "A business good with this name already exists at this venue.",
          );
        }
        throw error;
      }

      const updated = await BusinessGood.findById(existing._id).lean<
        StoredBusinessGood | null
      >();
      if (!updated) {
        throw notFound("Business good not found!");
      }

      return reply
        .code(200)
        .send(
          await projectVenueGood(await hydrateLegacyGood(updated), true),
        );
    },
  );
};
