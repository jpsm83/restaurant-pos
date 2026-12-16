import type { Types } from "mongoose";

/**
 * A recorded settlement entry against one Business's sales instance (bill).
 * In stage 1 a recorded payment is settled immediately: there is no pending
 * state and no provider reference.
 */
export interface IPayment {
  _id?: Types.ObjectId;
  businessId: Types.ObjectId;
  salesInstanceId: Types.ObjectId;
  paymentMethodType: "Cash" | "Card";
  methodBranch: string;
  amount: number;
  takenByUserId: Types.ObjectId;
  takenByCapacity: "employee";
  takenAt: Date;
  status: "settled";
  deleted?: boolean;
  deletedAt?: Date;
  deletedBy?: Types.ObjectId;
}
