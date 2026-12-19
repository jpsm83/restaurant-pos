/**
 * Shared staff-tab target lookup for customer document reads: resolve the
 * non-deleted sales instance and require employee-layer access to its venue.
 */
import type { Types } from "mongoose";
import { meetsBusinessLayer } from "../access/requireBusinessLayer.ts";
import { resolveEffectiveAccess } from "../access/resolveEffectiveAccess.ts";
import SalesInstance from "../models/salesInstance.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";

export interface ReadableDocumentInstance {
  _id: Types.ObjectId;
  businessId: Types.ObjectId;
  salesPointId?: Types.ObjectId;
  billNumber?: number;
  billRequestedAt?: Date;
}

export type ReadableDocumentTargetResult =
  | { ok: true; instance: ReadableDocumentInstance }
  | { ok: false; reason: "not_found" | "forbidden" };

export async function loadReadableDocumentTarget(params: {
  salesInstanceId: Types.ObjectId;
  actorUserId: string;
}): Promise<ReadableDocumentTargetResult> {
  const instance = await SalesInstance.findOne(
    withSoftDeleteFilter({ _id: params.salesInstanceId }),
  )
    .select("businessId salesPointId billNumber billRequestedAt")
    .lean<ReadableDocumentInstance | null>();

  if (!instance) return { ok: false, reason: "not_found" };

  const access = await resolveEffectiveAccess({
    userId: params.actorUserId,
    businessId: String(instance.businessId),
  });
  if (!meetsBusinessLayer(access, "employee")) {
    return { ok: false, reason: "forbidden" };
  }
  return { ok: true, instance };
}
