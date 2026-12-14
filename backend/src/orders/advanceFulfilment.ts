/**
 * Advance a batch's single fulfilment slice one step forward.
 *
 * The slice starts at `Sent` and moves `Preparing → Ready → Delivered`. The
 * caller names the next step; this module writes `fulfilmentStatus` itself
 * and refuses any step that is not exactly the next one. The status stays on
 * the slice — orders are not touched.
 */
import { Types } from "mongoose";
import {
  fulfilmentStatusEnums,
  type FulfilmentStatus,
} from "restaurant-pos-packages/enums";
import type { IBatch } from "restaurant-pos-packages/interfaces/IBatch";

import Batch from "../models/batch.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";

const SEQUENCE: readonly FulfilmentStatus[] = fulfilmentStatusEnums;

export type AdvanceTarget = Exclude<FulfilmentStatus, "Sent">;

/** The status immediately after `current`, or null at `Delivered`. */
const nextFulfilmentStatus = (
  current: FulfilmentStatus,
): AdvanceTarget | null => {
  const index = SEQUENCE.indexOf(current);
  if (index < 0 || index >= SEQUENCE.length - 1) {
    return null;
  }
  return SEQUENCE[index + 1] as AdvanceTarget;
};

export interface AdvanceFulfilmentParams {
  batchId: Types.ObjectId;
  businessId: Types.ObjectId;
  to: AdvanceTarget;
  now?: Date;
}

export type AdvanceFulfilmentResult =
  | { ok: true; batch: IBatch }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "not_next" };

const advanceFulfilment = async (
  params: AdvanceFulfilmentParams,
): Promise<AdvanceFulfilmentResult> => {
  const existing = await Batch.findOne(
    withSoftDeleteFilter({
      _id: params.batchId,
      businessId: params.businessId,
    }),
  )
    .select("slices")
    .lean();

  if (!existing) {
    return { ok: false, reason: "not_found" };
  }

  const slices = existing.slices ?? [];
  if (slices.length !== 1) {
    return { ok: false, reason: "not_next" };
  }

  const current = slices[0].fulfilmentStatus;
  if (params.to !== nextFulfilmentStatus(current)) {
    return { ok: false, reason: "not_next" };
  }

  const now = params.now ?? new Date();
  const updated = await Batch.findOneAndUpdate(
    withSoftDeleteFilter({
      _id: params.batchId,
      businessId: params.businessId,
      "slices.0.fulfilmentStatus": current,
    }),
    {
      $set: {
        "slices.0.fulfilmentStatus": params.to,
        "slices.0.setAt": now,
      },
    },
    { returnDocument: "after" },
  ).lean();

  if (!updated) {
    // The slice moved between the read and the write. The batch still exists;
    // the caller has to read the current status and try the next step.
    return { ok: false, reason: "not_next" };
  }

  return { ok: true, batch: updated as unknown as IBatch };
};

export default advanceFulfilment;
