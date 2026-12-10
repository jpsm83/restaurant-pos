/**
 * Choice-group DTOs — venue-scoped reusable single-select label groups.
 *
 * Strict (unknown keys rejected). Choices are label-only objects; price, cost,
 * inventory, allergen, and preparation-time fields on a choice are refused.
 * The server-owned `_id`, `businessId`, and soft-delete markers never appear
 * in a body DTO.
 */
import { z } from "zod";

import {
  coercedBooleanSchema,
  objectIdSchema,
  sanitizedString,
} from "./primitives.ts";

const choiceLabelSchema = z.strictObject({
  label: sanitizedString("Choice label is required!"),
});

function uniqueChoiceLabels(
  choices: Array<{ label: string }>,
  ctx: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  for (let i = 0; i < choices.length; i += 1) {
    const key = choices[i]!.label.toLowerCase();
    if (seen.has(key)) {
      ctx.addIssue({
        code: "custom",
        path: ["choices", i, "label"],
        message: "Choice labels must be unique within the group!",
      });
      return;
    }
    seen.add(key);
  }
}

const choicesField = z
  .array(choiceLabelSchema)
  .min(1, "At least one choice is required!")
  .superRefine(uniqueChoiceLabels);

/** Path params for `GET`/`POST /business/:businessId/choice-groups`. */
export const choiceGroupByBusinessParamsSchema = z.strictObject({
  businessId: objectIdSchema,
});

/** Path params for `GET`/`PATCH`/`DELETE .../choice-groups/:choiceGroupId`. */
export const choiceGroupIdParamsSchema = z.strictObject({
  businessId: objectIdSchema,
  choiceGroupId: objectIdSchema,
});

const settableChoiceGroupFields = {
  name: sanitizedString("Name is required!"),
  required: coercedBooleanSchema,
  choices: choicesField,
};

/** Body for `POST /business/:businessId/choice-groups`. */
export const createChoiceGroupBodySchema = z.strictObject(
  settableChoiceGroupFields,
);

/** Body for `PATCH /business/:businessId/choice-groups/:choiceGroupId`. */
export const updateChoiceGroupBodySchema = z.strictObject(
  settableChoiceGroupFields,
);

export type ChoiceGroupByBusinessParams = z.infer<
  typeof choiceGroupByBusinessParamsSchema
>;
export type ChoiceGroupIdParams = z.infer<typeof choiceGroupIdParamsSchema>;
export type CreateChoiceGroupBody = z.infer<typeof createChoiceGroupBodySchema>;
export type UpdateChoiceGroupBody = z.infer<typeof updateChoiceGroupBodySchema>;
