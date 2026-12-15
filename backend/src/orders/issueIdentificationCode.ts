/**
 * Issue a batch identification code that is unique within one business.
 * Redraws on collision. Returns null when every attempt is already taken.
 */
import { ClientSession, Types } from "mongoose";
import Batch from "../models/batch.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import {
  generateIdentificationCode,
  type RandomSource,
} from "./identificationCode.ts";

const MAX_CODE_ATTEMPTS = 5;

export async function issueUniqueIdentificationCode(params: {
  businessId: Types.ObjectId;
  session: ClientSession;
  now: Date;
  random?: RandomSource;
}): Promise<string | null> {
  for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
    const candidate = generateIdentificationCode(params.now, params.random);
    const existing = await Batch.findOne(
      withSoftDeleteFilter(
        { businessId: params.businessId, identificationCode: candidate },
        true,
      ),
    )
      .select("_id")
      .session(params.session)
      .lean();
    if (!existing) {
      return candidate;
    }
  }
  return null;
}
