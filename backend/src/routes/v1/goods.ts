/**
 * Venue-scoped business goods — list, create, read, and edit.
 *
 * GET is available to any venue member or Owner. POST and PATCH are
 * manager-or-above, including Owner access. Writes accept JSON or multipart
 * (images on the multipart rail). Writes do not record an audit entry or push
 * a live event. Every error is raised as an `AppError` so the global handler
 * emits RFC 9457 `application/problem+json`.
 */
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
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
import {
  parseMultipart,
  validateFields,
  type MultipartFile,
} from "../../schemas/multipart.ts";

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

      const hydrated = await Promise.all(docs.map((doc) => hydrateLegacyGood(doc)));
      const nodes = await loadSubcategoryMap(
        hydrated.map((doc) => doc.subcategoryId),
      );
      const choiceGroups = await loadChoiceGroupMap(
        hydrated.flatMap((doc) => doc.choiceGroupIds ?? []),
      );
      const body = hydrated.map((doc) =>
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

      const hydrated = await hydrateLegacyGood(doc);
      const nodes = await loadSubcategoryMap([hydrated.subcategoryId]);
      const choiceGroups = await loadChoiceGroupMap(
        hydrated.choiceGroupIds ?? [],
      );
      return reply.code(200).send(
        projectGood(
          hydrated,
          nodes.get(String(hydrated.subcategoryId ?? "")),
          manager,
          choiceGroupsInOrder(hydrated.choiceGroupIds, choiceGroups),
        ),
      );
    },
  );
};
