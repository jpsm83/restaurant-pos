/**
 * Read the active immutable snapshot body for a sales instance and kind, or
 * null when no active snapshot exists yet.
 */
import type { Types } from "mongoose";
import type { DocumentKind } from "restaurant-pos-packages/enums";
import type { ICustomerBill } from "restaurant-pos-packages/interfaces/ICustomerBill";
import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";
import CustomerDocument from "../models/customerDocument.ts";
import { withSupersedesMarker } from "./customerDocumentSnapshot.ts";

export async function readActiveDocumentBody<
  T extends ICustomerBill | ICustomerReceipt,
>(salesInstanceId: Types.ObjectId, kind: DocumentKind): Promise<T | null> {
  const snapshot = await CustomerDocument.findOne({
    salesInstanceId,
    kind,
    status: "active",
  })
    .select("body supersedesNumber")
    .lean<{ body: T; supersedesNumber?: number } | null>();
  if (!snapshot) return null;
  return withSupersedesMarker(snapshot.body, snapshot.supersedesNumber);
}
