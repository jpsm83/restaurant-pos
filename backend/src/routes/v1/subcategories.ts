/**
 * Subcategory tree routes — venue-scoped reads and manager-or-above writes.
 *
 * GET is available to any venue member or Owner and seeds the platform default
 * tree. POST adds a node under a
 * main category or an existing node. PATCH renames a venue-added node. DELETE
 * soft-deletes a venue-added node that has no active child and no active
 * business good. Writes do not record an audit entry or push a live event.
 * Every error is raised as an `AppError` so the global handler emits RFC 9457
 * `application/problem+json`.
 */
import type { FastifyPluginAsync } from "fastify";
import { Types } from "mongoose";
import type { ISubcategory } from "restaurant-pos-packages/interfaces/ISubcategory";
import {
  createSubcategoryBodySchema,
  subcategoryByBusinessParamsSchema,
  subcategoryIdParamsSchema,
  updateSubcategoryBodySchema,
  type CreateSubcategoryBody,
  type SubcategoryByBusinessParams,
  type SubcategoryIdParams,
  type UpdateSubcategoryBody,
} from "restaurant-pos-packages/schemas/subcategory";

import { KEYED_ATTEMPT, NATURAL_ATTEMPT } from "../../idempotency/attemptRail.ts";
import { createAuthHook } from "../../auth/middleware.ts";
import { requireBusinessLayer } from "../../access/requireBusinessLayer.ts";
import {
  conflict,
  domainForbidden,
  notFound,
} from "../../errors/appError.ts";
import BusinessGood from "../../models/businessGood.ts";
import Subcategory from "../../models/subcategory.ts";
import { markAsDeletedById, withSoftDeleteFilter } from "../../models/softDelete.ts";
import { isDuplicateKeyError } from "../../mongo/duplicateKey.ts";
import {
  readSubcategoryTree,
  seedDefaultSubcategories,
  serializeNode,
} from "../../subcategories/subcategoryTree.ts";

function parentIdValue(
  parentId: string | undefined,
): Types.ObjectId | null {
  return parentId ? new Types.ObjectId(parentId) : null;
}

async function loadVenueNode(
  businessId: string,
  subcategoryId: string,
): Promise<ISubcategory & { _id: Types.ObjectId }> {
  const node = await Subcategory.findOne(
    withSoftDeleteFilter({
      _id: new Types.ObjectId(subcategoryId),
      businessId: new Types.ObjectId(businessId),
    }),
  ).lean<ISubcategory & { _id: Types.ObjectId }>();

  if (!node) {
    throw notFound("Subcategory not found!");
  }
  return node;
}

export const subcategoriesRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Params: SubcategoryByBusinessParams }>(
    "/:businessId/subcategories",
    {
      preValidation: [createAuthHook(app)],
      schema: { params: subcategoryByBusinessParamsSchema },
    },
    async (req, reply) => {
      await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "employee",
      });

      const tree = await readSubcategoryTree(req.params.businessId);
      return reply.code(200).send(tree);
    },
  );

  app.post<{
    Params: SubcategoryByBusinessParams;
    Body: CreateSubcategoryBody;
  }>(
    "/:businessId/subcategories",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: subcategoryByBusinessParamsSchema,
        body: createSubcategoryBodySchema,
      },
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "manager",
      });
      await seedDefaultSubcategories(req.params.businessId);

      const { label, mainCategory, parentId } = req.body;
      const businessObjectId = new Types.ObjectId(req.params.businessId);
      const parentObjectId = parentIdValue(parentId);

      if (parentObjectId) {
        const parent = await Subcategory.findOne(
          withSoftDeleteFilter({
            _id: parentObjectId,
            businessId: businessObjectId,
          }),
        ).lean<ISubcategory>();
        if (!parent) {
          throw notFound("Parent subcategory not found!");
        }
        if (parent.mainCategory !== mainCategory) {
          throw domainForbidden("Parent must be in the same main category.");
        }
      }

      const sibling = await Subcategory.findOne(
        withSoftDeleteFilter({
          businessId: businessObjectId,
          mainCategory,
          parentId: parentObjectId,
          label,
        }),
      )
        .select("_id")
        .lean();
      if (sibling) {
        throw conflict("A subcategory with this label already exists under that parent.");
      }

      try {
        const created = await Subcategory.create({
          businessId: businessObjectId,
          mainCategory,
          label,
          parentId: parentObjectId,
          seeded: false,
        });
        return reply.code(201).send({
          ...serializeNode(created),
          children: [],
        });
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          throw conflict(
            "A subcategory with this label already exists under that parent.",
          );
        }
        throw error;
      }
    },
  );

  app.patch<{
    Params: SubcategoryIdParams;
    Body: UpdateSubcategoryBody;
  }>(
    "/:businessId/subcategories/:subcategoryId",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: subcategoryIdParamsSchema,
        body: updateSubcategoryBodySchema,
      },
      config: NATURAL_ATTEMPT,
    },
    async (req, reply) => {
      await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "manager",
      });
      await seedDefaultSubcategories(req.params.businessId);

      const node = await loadVenueNode(
        req.params.businessId,
        req.params.subcategoryId,
      );
      if (node.seeded) {
        throw conflict("Seeded subcategory labels cannot be changed.");
      }

      const sibling = await Subcategory.findOne(
        withSoftDeleteFilter({
          _id: { $ne: node._id },
          businessId: node.businessId,
          mainCategory: node.mainCategory,
          parentId: node.parentId ?? null,
          label: req.body.label,
        }),
      )
        .select("_id")
        .lean();
      if (sibling) {
        throw conflict("A subcategory with this label already exists under that parent.");
      }

      try {
        const updated = await Subcategory.findOneAndUpdate(
          withSoftDeleteFilter({ _id: node._id }),
          { $set: { label: req.body.label } },
          { returnDocument: "after" },
        ).lean<ISubcategory & { _id: Types.ObjectId }>();
        if (!updated) {
          throw notFound("Subcategory not found!");
        }
        return reply.code(200).send({
          ...serializeNode(updated),
          children: [],
        });
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          throw conflict(
            "A subcategory with this label already exists under that parent.",
          );
        }
        throw error;
      }
    },
  );

  app.delete<{ Params: SubcategoryIdParams }>(
    "/:businessId/subcategories/:subcategoryId",
    {
      preValidation: [createAuthHook(app)],
      schema: { params: subcategoryIdParamsSchema },
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "manager",
      });
      await seedDefaultSubcategories(req.params.businessId);

      const node = await loadVenueNode(
        req.params.businessId,
        req.params.subcategoryId,
      );
      if (node.seeded) {
        throw conflict("Seeded subcategory nodes cannot be deleted.");
      }

      const children = await Subcategory.find(
        withSoftDeleteFilter({ parentId: node._id }),
      )
        .select("label")
        .lean<Array<{ label: string }>>();
      if (children.length > 0) {
        throw conflict(
          `Cannot delete: child nodes still use it: ${children
            .map((child) => child.label)
            .join(", ")}`,
        );
      }

      const goods = await BusinessGood.find(
        withSoftDeleteFilter({
          businessId: node.businessId,
          $or: [
            { subcategoryId: node._id },
            { subCategory: String(node._id) },
          ],
        }),
      )
        .select("name")
        .lean<Array<{ name: string }>>();
      if (goods.length > 0) {
        throw conflict(
          `Cannot delete: goods still use it: ${goods
            .map((good) => good.name)
            .join(", ")}`,
        );
      }

      const wasDeleted = await markAsDeletedById(
        Subcategory,
        String(node._id),
        { deletedBy: req.authSession!.id },
      );
      if (!wasDeleted) {
        throw conflict("Subcategory already deleted!");
      }

      return reply.code(200).send({
        ...serializeNode(node),
        children: [],
      });
    },
  );
};
