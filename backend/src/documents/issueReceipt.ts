/**
 * Receipt issuance inside the settlement close transaction.
 *
 * Allocates the next lifelong per-Business receipt number, builds and stores
 * the immutable receipt snapshot, and — when the tab had a bill number —
 * freezes the final bill snapshot under that same bill number. Rollback
 * consumes no number and concurrent settlements cannot duplicate one.
 */
import type { ClientSession, Types } from "mongoose";
import type { ICustomerBill } from "restaurant-pos-packages/interfaces/ICustomerBill";
import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";
import type { DocumentKind } from "restaurant-pos-packages/enums";
import CustomerDocument from "../models/customerDocument.ts";
import SalesInstance from "../models/salesInstance.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { buildCustomerBill } from "./buildCustomerBill.ts";
import { buildCustomerReceipt } from "./buildCustomerReceipt.ts";
import { allocateDocumentNumber } from "./documentSequence.ts";
import {
  buildReviewInviteUrl,
  mintReviewInviteToken,
} from "./reviewQr.ts";

export interface IssueReceiptInstance {
  _id: Types.ObjectId;
  businessId: Types.ObjectId;
  salesPointId?: Types.ObjectId;
  dailyReferenceNumber?: number;
  billNumber?: number;
  billRequestedAt?: Date;
}

interface CustomerDocumentRecord {
  businessId: Types.ObjectId;
  salesInstanceId: Types.ObjectId;
  kind: DocumentKind;
  number: number;
  status: "active";
  issuedAt: Date;
  workDay: string;
  timezone: string;
  dailyReferenceNumber?: number;
  reviewInviteToken?: string;
  reviewInviteUrl?: string;
  body: ICustomerBill | ICustomerReceipt;
}

export async function issueReceiptDocuments(params: {
  instance: IssueReceiptInstance;
  now: Date;
  session: ClientSession;
}): Promise<{ receiptNumber: number; receipt: ICustomerReceipt }> {
  const { instance, now, session } = params;
  const reviewInviteToken = mintReviewInviteToken();
  const reviewInviteUrl = buildReviewInviteUrl(reviewInviteToken);
  const receiptNumber = await allocateDocumentNumber({
    businessId: instance.businessId,
    kind: "receipt",
    session,
  });
  const receipt = await buildCustomerReceipt({
    salesInstance: {
      _id: instance._id,
      businessId: instance.businessId,
      salesPointId: instance.salesPointId,
      billNumber: instance.billNumber,
      receiptNumber,
    },
    issuedAt: now,
    copyKind: "original",
    reviewInvite: { token: reviewInviteToken, url: reviewInviteUrl },
    session,
  });

  const records: CustomerDocumentRecord[] = [];
  const recordBase = {
    businessId: instance.businessId,
    salesInstanceId: instance._id,
    status: "active" as const,
    timezone: receipt.timezone,
    dailyReferenceNumber: instance.dailyReferenceNumber,
  };
  if (instance.billNumber != null) {
    const finalBill = await buildCustomerBill({
      salesInstance: {
        _id: instance._id,
        businessId: instance.businessId,
        salesPointId: instance.salesPointId,
        billNumber: instance.billNumber,
        billRequestedAt: instance.billRequestedAt ?? now,
      },
      copyKind: "reprint",
      session,
    });
    records.push({
      ...recordBase,
      kind: "bill",
      number: instance.billNumber,
      issuedAt: new Date(finalBill.issuedAt),
      workDay: finalBill.workDay,
      timezone: finalBill.timezone,
      body: finalBill,
    });
  }
  records.push({
    ...recordBase,
    kind: "receipt",
    number: receiptNumber,
    issuedAt: now,
    workDay: receipt.workDay,
    reviewInviteToken,
    reviewInviteUrl,
    body: receipt,
  });
  await CustomerDocument.insertMany(records, { session, ordered: true });

  const stored = await SalesInstance.updateOne(
    withSoftDeleteFilter({ _id: instance._id }),
    { $set: { receiptNumber, receiptIssuedAt: now } },
    { session },
  );
  if (stored.modifiedCount !== 1) {
    throw new Error("Failed to store the sales instance receipt number!");
  }

  return { receiptNumber, receipt };
}
