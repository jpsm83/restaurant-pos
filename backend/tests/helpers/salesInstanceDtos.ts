import type { z } from "zod";

import {
  createSalesInstanceBodySchema,
  patchStaffTabBodySchema,
  salesInstanceIdParamsSchema,
  salesInstancesByBusinessParamsSchema,
  salesInstancesByUserParamsSchema,
  salesInstancesIncludeDeletedQuerySchema,
  transferSalesPointBodySchema,
  updateSalesInstanceBodySchema,
} from "restaurant-pos-packages/schemas/salesInstances";

/**
 * Every core salesInstances DTO, keyed by name, for the shared server-owned
 * field sweep in the parity test. Keep this the single list so adding a DTO
 * updates the sweep at once.
 */
export const salesInstanceDtoSchemas: Record<string, z.ZodObject> = {
  createSalesInstanceBodySchema,
  patchStaffTabBodySchema,
  salesInstanceIdParamsSchema,
  updateSalesInstanceBodySchema,
  transferSalesPointBodySchema,
  salesInstancesByBusinessParamsSchema,
  salesInstancesByUserParamsSchema,
  salesInstancesIncludeDeletedQuerySchema,
};
