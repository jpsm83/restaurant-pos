import type { Types } from "mongoose";
import type { FulfilmentStatus } from "restaurant-pos-packages/enums";

/**
 * One fulfilment slice on a batch. In this slice every batch carries exactly
 * one slice (no prep-area routing yet); it starts at `Sent` and advances
 * forward-only through the shared fulfilment-status enum.
 */
export interface IBatchSlice {
  fulfilmentStatus: FulfilmentStatus;
  /** When this status was set. */
  setAt: Date;
}

/**
 * A first-class send batch: a set of draft orders committed together on one
 * tab. It owns the server-issued identification code and the fulfilment
 * slices; orders reference it back through `IOrder.batchId`.
 */
export interface IBatch {
  _id?: Types.ObjectId;
  identificationCode: string;
  businessId: Types.ObjectId;
  salesInstanceId: Types.ObjectId;
  sentByUserId?: Types.ObjectId;
  sentAsRole?: "employee" | "customer";
  sentAt?: Date;
  slices: IBatchSlice[];
  deleted?: boolean;
  deletedAt?: Date;
  deletedBy?: Types.ObjectId;
}
