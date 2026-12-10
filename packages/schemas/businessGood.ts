/**
 * BusinessGood DTOs — client-settable fields for venue-scoped goods writes
 * and list queries. Server-owned composition, cost, and image URL fields are
 * omitted so a client that sends them gets a 400. Edit may send `imageIds`
 * (keep order); new files arrive on the multipart rail under `images`.
 */
import { z } from "zod";

import {
  availabilityStateEnums,
  currencyMinorUnitDigits,
  goodsTaxCategoriesEnums,
  sellableMainCategoriesEnums,
} from "../enums.ts";
import {
  coercedBooleanSchema,
  coercedIntSchema,
  coercedNumberSchema,
  emptyToUndefined,
  type EnumValues,
  freeTextString,
  jsonField,
  objectIdSchema,
  sanitizedString,
} from "./primitives.ts";

const sellableMainCategorySchema = z.enum(
  sellableMainCategoriesEnums as unknown as EnumValues,
  "Invalid main category!",
);

const goodsTaxCategorySchema = z.enum(
  goodsTaxCategoriesEnums as unknown as EnumValues,
  "Invalid tax category!",
);

function fractionDigitCount(value: number): number {
  if (!Number.isFinite(value)) return Number.POSITIVE_INFINITY;
  const text = value.toString().toLowerCase();
  if (text.includes("e")) {
    const [mantissa, exponentRaw] = text.split("e");
    const exponent = Number(exponentRaw);
    const mantissaFraction = mantissa.includes(".")
      ? mantissa.split(".")[1]!.length
      : 0;
    return Math.max(0, mantissaFraction - exponent);
  }
  const dot = text.indexOf(".");
  return dot === -1 ? 0 : text.length - dot - 1;
}

/**
 * Tax-inclusive selling price in a venue currency. Extra fraction digits are
 * rejected, never rounded. Zero is allowed.
 */
export function taxInclusiveSellingPriceSchema(currency: string) {
  const digits = currencyMinorUnitDigits(currency);
  return coercedNumberSchema
    .min(0, "Selling price must be zero or greater!")
    .refine(
      (value) => fractionDigitCount(value) <= digits,
      "Selling price must match the currency minor unit!",
    );
}

/**
 * Client-settable identity and sales fields. Create and edit accept the same
 * complete set: the edit is a full replacement of these fields, not a patch of
 * some of them. Availability and composition stay out of both. Ordered
 * `choiceGroupIds` are assigned here (empty allowed). Edit may optionally send
 * `imageIds` to replace the image set.
 */
const settableBusinessGoodFields = {
  name: sanitizedString("Name is required!"),
  keyword: sanitizedString("Keyword is required!"),
  mainCategory: sellableMainCategorySchema,
  subcategoryId: objectIdSchema,
  taxCategory: goodsTaxCategorySchema,
  sellingPrice: coercedNumberSchema.min(
    0,
    "Selling price must be zero or greater!",
  ),
  preparationTime: coercedIntSchema.min(
    0,
    "Preparation time must be a whole number of minutes, zero or greater!",
  ),
  onMenu: coercedBooleanSchema,
  addOn: coercedBooleanSchema,
  description: z.preprocess(emptyToUndefined, freeTextString().optional()),
  /** Ordered assignment; JSON-encoded on multipart. Empty clears assignment. */
  choiceGroupIds: jsonField(z.array(objectIdSchema)),
};

/** Keep-ids for an image replace; JSON-encoded on multipart. Max three. */
const imageIdsField = jsonField(z.array(objectIdSchema).max(3));

export const createBusinessGoodBodySchema = z.strictObject(
  settableBusinessGoodFields,
);

/**
 * Body for `PATCH /business/:businessId/goods/:businessGoodId`. Same required
 * fields as create. Omitted `imageIds` leaves stored images unchanged; a
 * present `imageIds` (plus any new `images` files) replaces the set.
 */
export const updateBusinessGoodBodySchema = z.strictObject({
  ...settableBusinessGoodFields,
  imageIds: imageIdsField.optional(),
});

/** Empty body for `POST .../goods/:businessGoodId/reactivate`. */
export const reactivateBusinessGoodBodySchema = z.preprocess(
  (value) => (value == null ? {} : value),
  z.strictObject({}),
);
/** Path params for `GET`/`POST /business/:businessId/goods`. */
export const businessGoodsByBusinessParamsSchema = z.strictObject({
  businessId: objectIdSchema,
});

/** Path params for `GET /business/:businessId/goods/:businessGoodId`. */
export const businessGoodIdParamsSchema = z.strictObject({
  businessId: objectIdSchema,
  businessGoodId: objectIdSchema,
});

/** List query: add-on filter for everyone; includeDeleted for manager+. */
export const businessGoodsListQuerySchema = z.strictObject({
  addOn: z.preprocess(emptyToUndefined, coercedBooleanSchema.optional()),
  includeDeleted: z.preprocess(
    emptyToUndefined,
    coercedBooleanSchema.optional(),
  ),
});

/** Detail GET query: includeDeleted for manager+ only (no list filters). */
export const businessGoodDetailQuerySchema = z.strictObject({
  includeDeleted: z.preprocess(
    emptyToUndefined,
    coercedBooleanSchema.optional(),
  ),
});

export const availabilityStateSchema = z.enum(
  availabilityStateEnums as unknown as EnumValues,
  "Invalid availability!",
);

export type CreateBusinessGoodBody = z.infer<typeof createBusinessGoodBodySchema>;
export type UpdateBusinessGoodBody = z.infer<typeof updateBusinessGoodBodySchema>;
export type BusinessGoodIdParams = z.infer<typeof businessGoodIdParamsSchema>;
export type BusinessGoodsByBusinessParams = z.infer<
  typeof businessGoodsByBusinessParamsSchema
>;
export type BusinessGoodsListQuery = z.infer<
  typeof businessGoodsListQuerySchema
>;
export type BusinessGoodDetailQuery = z.infer<
  typeof businessGoodDetailQuerySchema
>;
