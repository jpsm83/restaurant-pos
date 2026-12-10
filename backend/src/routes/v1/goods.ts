/**
 * Venue-scoped business goods — list, create, read, and edit.
 *
 * GET is available to any venue member or Owner. POST and PATCH are
 * manager-or-above, including Owner access. Writes do not record an audit entry
 * or push a live event. Every error is raised as an `AppError` so the global
 * handler emits RFC 9457 `application/problem+json`.
 */
import type { FastifyPluginAsync } from "fastify";
import { Types } from "mongoose";
import type { AccessLayer } from "restaurant-pos-packages/access";
import type { ISubcategory } from "restaurant-pos-packages/interfaces/ISubcategory";
import {
  businessGoodDetailQuerySchema,
  businessGoodIdParamsSchema,
  businessGoodsByBusinessParamsSchema,
  businessGoodsListQuerySchema,
  createBusinessGoodBodySchema,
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
import { requireBusinessLayer } from "../../access/requireBusinessLayer.ts";
import {
  hydrateLegacyGood,
  isManagerOrAbove,
  loadSubcategoryMap,
  projectGood,
  type StoredBusinessGood,
} from "../../businessGoods/readBusinessGood.ts";
import {
  badRequest,
  conflict,
  forbidden,
  notFound,
} from "../../errors/appError.ts";
import Business from "../../models/business.ts";
import BusinessGood from "../../models/businessGood.ts";
import Subcategory from "../../models/subcategory.ts";
import { withSoftDeleteFilter } from "../../models/softDelete.ts";
import { isDuplicateKeyError } from "../../mongo/duplicateKey.ts";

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

      const hydrated = await Promise.all(docs.map((doc) => hydrateLegacyGood(doc)));
      const nodes = await loadSubcategoryMap(
        hydrated.map((doc) => doc.subcategoryId),
      );
      const body = hydrated.map((doc) =>
        projectGood(
          doc,
          nodes.get(String(doc.subcategoryId ?? "")),
          manager,
        ),
      );
      return reply.code(200).send(body);
    },
  );

  app.post<{
    Params: BusinessGoodsByBusinessParams;
    Body: CreateBusinessGoodBody;
  }>(
    "/:businessId/goods",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: businessGoodsByBusinessParamsSchema,
        body: createBusinessGoodBodySchema,
      },
    },
    async (req, reply) => {
      await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "manager",
      });

      const createBody = req.body;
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
          ...(createBody.description !== undefined
            ? { description: createBody.description }
            : {}),
        });
        const stored = created.toObject() as StoredBusinessGood;
        return reply.code(201).send(projectGood(stored, node, true));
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
    Body: UpdateBusinessGoodBody;
  }>(
    "/:businessId/goods/:businessGoodId",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: businessGoodIdParamsSchema,
        body: updateBusinessGoodBodySchema,
      },
    },
    async (req, reply) => {
      await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "manager",
      });

      const updateBody = req.body;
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

      // Settable fields are replaced; images, choice-group assignment, and
      // composition stay as stored. A legacy document with no availability is
      // settled to its derived state in the same atomic write, so a failed save
      // still changes nothing.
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
      };
      if (!existing.availability) {
        set.availability =
          existing.available === false ? "Manually unavailable" : "Available";
        set.available = set.availability === "Available";
      }
      const update: Record<string, unknown> = {};
      if (updateBody.description !== undefined) {
        set.description = updateBody.description;
      } else {
        update.$unset = { description: "" };
      }
      update.$set = set;

      try {
        const updated = await BusinessGood.findOneAndUpdate(
          { _id: existing._id, businessId: existing.businessId },
          update,
          { returnDocument: "after" },
        ).lean<StoredBusinessGood | null>();
        if (!updated) {
          throw notFound("Business good not found!");
        }
        return reply.code(200).send(projectGood(updated, node, true));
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

      const hydrated = await hydrateLegacyGood(doc);
      const nodes = await loadSubcategoryMap([hydrated.subcategoryId]);
      return reply
        .code(200)
        .send(
          projectGood(
            hydrated,
            nodes.get(String(hydrated.subcategoryId ?? "")),
            manager,
          ),
        );
    },
  );
};
