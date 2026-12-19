import type { Types } from "mongoose";
import type {
  PaymentStatus,
  PaymentTakenByCapacity,
  RecordablePaymentMethodType,
} from "../enums.ts";

/**
 * A recorded settlement entry against one Business's sales instance (bill).
 * In stage 1 a recorded payment is settled immediately: there is no pending
 * state and no provider reference.
 */
export interface IPayment {
  _id?: Types.ObjectId;
  businessId: Types.ObjectId;
  salesInstanceId: Types.ObjectId;
  paymentMethodType: RecordablePaymentMethodType;
  methodBranch: string;
  amount: number;
  /**
   * The recorded tip taken on this payment, in the business currency.
   * Digital payments only — cash never carries a tip. The tip is recorded
   * separately from `amount` and never settles the bill. Absent on payments
   * recorded before tips existed; read as 0.
   */
  tipAmount?: number;
  /**
   * Tip-category tax drawn out of `tipAmount`, recorded as a snapshot when
   * the payment is taken. Absent on payments recorded before tip tax
   * existed; read as 0. Cash payments never carry a tip, so this is 0.
   */
  tipTaxAmount?: number;
  /**
   * Resolved tender outcome persisted at settlement so receipts can be
   * reconstructed deterministically. Existing rows without these fields read
   * as tendered = amount + tip, change = 0, kept = 0.
   */
  tenderedAmount?: number;
  changeAmount?: number;
  keptAmount?: number;
  takenByUserId: Types.ObjectId;
  takenByCapacity: PaymentTakenByCapacity;
  takenAt: Date;
  status: PaymentStatus;
  deleted?: boolean;
  deletedAt?: Date;
  deletedBy?: Types.ObjectId;
}
