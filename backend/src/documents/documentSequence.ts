/**
 * Platform-owned document numbering: one lifelong sequence per Business per
 * document kind (bill and receipt), independent of each other and never reset
 * by work day. Allocation increments inside the caller's transaction so a
 * rollback consumes no number and concurrent acts cannot duplicate one.
 */
import type { ClientSession, Types } from "mongoose";
import type { DocumentKind } from "restaurant-pos-packages/enums";
import DocumentSequence from "../models/documentSequence.ts";

export interface AllocateDocumentNumberParams {
  businessId: Types.ObjectId;
  kind: DocumentKind;
  session: ClientSession;
}

/**
 * Atomically allocate the next number for a Business's document sequence.
 * The upsert creates the (business, kind) row on first use inside the same
 * transaction; the unique key plus the transaction makes concurrent first
 * allocations serialize or retry as a transient conflict.
 */
export async function allocateDocumentNumber(
  params: AllocateDocumentNumberParams,
): Promise<number> {
  const sequence = await DocumentSequence.findOneAndUpdate(
    { businessId: params.businessId, kind: params.kind },
    { $inc: { lastNumber: 1 } },
    { upsert: true, session: params.session, returnDocument: "after" },
  ).lean<{ lastNumber: number } | null>();

  if (!sequence) {
    throw new Error("Failed to allocate document number!");
  }
  return sequence.lastNumber;
}
