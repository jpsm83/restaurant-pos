/**
 * Subcategory DTOs — the request bodies and path params the subcategory
 * routes accept.
 *
 * Strict (unknown keys rejected) and client-settable only: the server-owned
 * `_id`, `businessId`, `seeded`, and soft-delete markers never appear in a
 * body DTO. Labels use the shared sanitized-string rules. `parentId` is
 * optional on create: omitted or blank means a top-level node under the
 * main category. Reparenting is not a client-settable update.
 */
import { z } from "zod";

import { sellableMainCategoriesEnums } from "../enums.ts";
import {
  emptyToUndefined,
  type EnumValues,
  objectIdSchema,
  sanitizedString,
} from "./primitives.ts";

const sellableMainCategorySchema = z.enum(
  sellableMainCategoriesEnums as unknown as EnumValues,
  "Invalid main category!",
);

/** Path params for `GET`/`POST /business/:businessId/subcategories`. */
export const subcategoryByBusinessParamsSchema = z.strictObject({
  businessId: objectIdSchema,
});

/** Path params for `PATCH`/`DELETE .../subcategories/:subcategoryId`. */
export const subcategoryIdParamsSchema = z.strictObject({
  businessId: objectIdSchema,
  subcategoryId: objectIdSchema,
});

/** Body for `POST /business/:businessId/subcategories`. */
export const createSubcategoryBodySchema = z.strictObject({
  label: sanitizedString("Label is required!"),
  mainCategory: sellableMainCategorySchema,
  parentId: z.preprocess(emptyToUndefined, objectIdSchema.optional()),
});

/** Body for `PATCH /business/:businessId/subcategories/:subcategoryId`. */
export const updateSubcategoryBodySchema = z.strictObject({
  label: sanitizedString("Label is required!"),
});

export type SubcategoryByBusinessParams = z.infer<
  typeof subcategoryByBusinessParamsSchema
>;
export type SubcategoryIdParams = z.infer<typeof subcategoryIdParamsSchema>;
export type CreateSubcategoryBody = z.infer<typeof createSubcategoryBodySchema>;
export type UpdateSubcategoryBody = z.infer<typeof updateSubcategoryBodySchema>;
