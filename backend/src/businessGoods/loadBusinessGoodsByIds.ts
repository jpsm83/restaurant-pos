import { Types, type ClientSession } from "mongoose";
import BusinessGood from "../models/businessGood.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";

/**
 * Load selected fields of active and soft-deleted BusinessGoods by id.
 * Already-sent lines may reference a good deleted later, so document and
 * settlement reads still need its name or tax category.
 */
export async function loadBusinessGoodsByIds<T>(
  ids: Iterable<string>,
  select: string,
  session: ClientSession | null,
): Promise<Array<{ _id: Types.ObjectId } & T>> {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) return [];

  return BusinessGood.find(
    withSoftDeleteFilter(
      { _id: { $in: uniqueIds.map((id) => new Types.ObjectId(id)) } },
      true,
    ),
  )
    .select(select)
    .session(session)
    .lean<Array<{ _id: Types.ObjectId } & T>>();
}
