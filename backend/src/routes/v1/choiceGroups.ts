/**
 * Choice-group routes — venue-scoped reads and manager-or-above writes.
 *
 * GET lists active groups ordered by name. POST creates a group. PATCH edits
 * name, required flag, and choices. DELETE soft-deletes when no active good
 * assigns the group; otherwise the refusal names those goods. Writes do not
 * record an audit entry or push a live event. Every error is raised as an
 * `AppError` so the global handler emits RFC 9457 `application/problem+json`.
 */
import type { FastifyPluginAsync } from "fastify";
import { Types } from "mongoose";
import type {
  ChoiceGroupView,
  IChoiceGroup,
} from "restaurant-pos-packages/interfaces/IChoiceGroup";
import {
  choiceGroupByBusinessParamsSchema,
  choiceGroupIdParamsSchema,
  createChoiceGroupBodySchema,
  updateChoiceGroupBodySchema,
  type ChoiceGroupByBusinessParams,
  type ChoiceGroupIdParams,
  type CreateChoiceGroupBody,
  type UpdateChoiceGroupBody,
} from "restaurant-pos-packages/schemas/choiceGroup";

import { createAuthHook } from "../../auth/middleware.ts";
import { requireBusinessLayer } from "../../access/requireBusinessLayer.ts";
import { conflict, notFound } from "../../errors/appError.ts";
import BusinessGood from "../../models/businessGood.ts";
import ChoiceGroup from "../../models/choiceGroup.ts";
import { markAsDeletedById, withSoftDeleteFilter } from "../../models/softDelete.ts";
import { isDuplicateKeyError } from "../../mongo/duplicateKey.ts";

type StoredChoiceGroup = IChoiceGroup & { _id: Types.ObjectId };

function serializeChoiceGroup(doc: StoredChoiceGroup): ChoiceGroupView {
  return {
    id: String(doc._id),
    name: doc.name,
    required: doc.required === true,
    choices: doc.choices.map((choice) => ({ label: choice.label })),
  };
}

async function loadVenueGroup(
  businessId: string,
  choiceGroupId: string,
): Promise<StoredChoiceGroup> {
  const group = await ChoiceGroup.findOne(
    withSoftDeleteFilter({
      _id: new Types.ObjectId(choiceGroupId),
      businessId: new Types.ObjectId(businessId),
    }),
  ).lean<StoredChoiceGroup | null>();

  if (!group) {
    throw notFound("Choice group not found!");
  }
  return group;
}

export const choiceGroupsRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Params: ChoiceGroupByBusinessParams }>(
    "/:businessId/choice-groups",
    {
      preValidation: [createAuthHook(app)],
      schema: { params: choiceGroupByBusinessParamsSchema },
    },
    async (req, reply) => {
      await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "employee",
      });

      const groups = await ChoiceGroup.find(
        withSoftDeleteFilter({
          businessId: new Types.ObjectId(req.params.businessId),
        }),
      )
        .sort({ name: 1, _id: 1 })
        .lean<StoredChoiceGroup[]>();

      return reply.code(200).send(groups.map(serializeChoiceGroup));
    },
  );

  app.get<{ Params: ChoiceGroupIdParams }>(
    "/:businessId/choice-groups/:choiceGroupId",
    {
      preValidation: [createAuthHook(app)],
      schema: { params: choiceGroupIdParamsSchema },
    },
    async (req, reply) => {
      await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "employee",
      });

      const group = await loadVenueGroup(
        req.params.businessId,
        req.params.choiceGroupId,
      );
      return reply.code(200).send(serializeChoiceGroup(group));
    },
  );

  app.post<{
    Params: ChoiceGroupByBusinessParams;
    Body: CreateChoiceGroupBody;
  }>(
    "/:businessId/choice-groups",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: choiceGroupByBusinessParamsSchema,
        body: createChoiceGroupBodySchema,
      },
    },
    async (req, reply) => {
      await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "manager",
      });

      const businessObjectId = new Types.ObjectId(req.params.businessId);
      const { name, required, choices } = req.body;

      const existing = await ChoiceGroup.findOne(
        withSoftDeleteFilter({
          businessId: businessObjectId,
          name,
        }),
      )
        .select("_id")
        .lean();
      if (existing) {
        throw conflict(
          "A choice group with this name already exists for this venue.",
        );
      }

      try {
        const created = await ChoiceGroup.create({
          businessId: businessObjectId,
          name,
          required,
          choices,
        });
        return reply
          .code(201)
          .send(serializeChoiceGroup(created.toObject() as StoredChoiceGroup));
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          throw conflict(
            "A choice group with this name already exists for this venue.",
          );
        }
        throw error;
      }
    },
  );

  app.patch<{
    Params: ChoiceGroupIdParams;
    Body: UpdateChoiceGroupBody;
  }>(
    "/:businessId/choice-groups/:choiceGroupId",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: choiceGroupIdParamsSchema,
        body: updateChoiceGroupBodySchema,
      },
    },
    async (req, reply) => {
      await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "manager",
      });

      const group = await loadVenueGroup(
        req.params.businessId,
        req.params.choiceGroupId,
      );
      const { name, required, choices } = req.body;

      const sibling = await ChoiceGroup.findOne(
        withSoftDeleteFilter({
          _id: { $ne: group._id },
          businessId: group.businessId,
          name,
        }),
      )
        .select("_id")
        .lean();
      if (sibling) {
        throw conflict(
          "A choice group with this name already exists for this venue.",
        );
      }

      try {
        const updated = await ChoiceGroup.findOneAndUpdate(
          withSoftDeleteFilter({ _id: group._id }),
          { $set: { name, required, choices } },
          { returnDocument: "after" },
        ).lean<StoredChoiceGroup | null>();
        if (!updated) {
          throw notFound("Choice group not found!");
        }
        return reply.code(200).send(serializeChoiceGroup(updated));
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          throw conflict(
            "A choice group with this name already exists for this venue.",
          );
        }
        throw error;
      }
    },
  );

  app.delete<{ Params: ChoiceGroupIdParams }>(
    "/:businessId/choice-groups/:choiceGroupId",
    {
      preValidation: [createAuthHook(app)],
      schema: { params: choiceGroupIdParamsSchema },
    },
    async (req, reply) => {
      await requireBusinessLayer({
        userId: req.authSession!.id,
        businessId: req.params.businessId,
        minimumLayer: "manager",
      });

      const group = await loadVenueGroup(
        req.params.businessId,
        req.params.choiceGroupId,
      );

      const goods = await BusinessGood.find(
        withSoftDeleteFilter({
          businessId: group.businessId,
          choiceGroupIds: group._id,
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

      const deleted = await markAsDeletedById(ChoiceGroup, String(group._id), {
        deletedBy: req.authSession!.id,
      });
      if (!deleted) {
        throw notFound("Choice group not found!");
      }
      return reply.code(204).send();
    },
  );
};
