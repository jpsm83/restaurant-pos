/**
 * Shared replacement seam for issued customer documents.
 *
 * Inside the caller's amendment transaction, rebuilds the current document
 * content from the amended state and issues a new number from each affected
 * kind's lifelong sequence for every active issued document (bill and/or
 * receipt). The prior snapshot is marked superseded with its successor number
 * while staying on file unchanged; the replacement states the number it
 * supersedes and the sales instance's active numbers move forward. A rollback
 * consumes no number and leaves the prior active snapshot intact.
 */
import type { ClientSession, Types } from "mongoose";
import type { DocumentKind } from "restaurant-pos-packages/enums";
import type { ICustomerBill } from "restaurant-pos-packages/interfaces/ICustomerBill";
import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";

import CustomerDocument from "../models/customerDocument.ts";
import SalesInstance from "../models/salesInstance.ts";
import { buildCustomerBill } from "./buildCustomerBill.ts";
import { buildCustomerReceipt } from "./buildCustomerReceipt.ts";
import { buildCustomerDocumentRecord } from "./customerDocumentSnapshot.ts";
import { allocateDocumentNumber } from "./documentSequence.ts";
import { mintReviewInvite } from "./reviewQr.ts";

interface ActiveDocumentSnapshot {
  _id: Types.ObjectId;
  kind: DocumentKind;
  number: number;
  linkedUserId?: Types.ObjectId;
}

interface ReplacementSalesInstance {
  businessId: Types.ObjectId;
  salesPointId?: Types.ObjectId;
  dailyReferenceNumber?: number;
  billNumber?: number;
  receiptNumber?: number;
}

interface ActiveNumbers {
  billNumber?: number;
  receiptNumber?: number;
}

interface ReplacementContent {
  body: ICustomerBill | ICustomerReceipt;
  numbers: ActiveNumbers;
}

async function buildReplacementContent(params: {
  prior: ActiveDocumentSnapshot;
  number: number;
  instance: ReplacementSalesInstance;
  salesInstanceId: Types.ObjectId;
  activeNumbers: ActiveNumbers;
  now: Date;
  session: ClientSession;
}): Promise<ReplacementContent> {
  const {
    prior,
    number,
    instance,
    salesInstanceId,
    activeNumbers,
    now,
    session,
  } = params;

  if (prior.kind === "bill") {
    const body = await buildCustomerBill({
      salesInstance: {
        _id: salesInstanceId,
        businessId: instance.businessId,
        salesPointId: instance.salesPointId,
        billNumber: number,
        billRequestedAt: now,
      },
      copyKind: "original",
      session,
    });
    return { body, numbers: { billNumber: number } };
  }

  const body = await buildCustomerReceipt({
    salesInstance: {
      _id: salesInstanceId,
      businessId: instance.businessId,
      salesPointId: instance.salesPointId,
      billNumber: activeNumbers.billNumber,
      receiptNumber: number,
    },
    issuedAt: now,
    copyKind: "original",
    // Every issued receipt snapshot carries its own review invite; the sparse
    // unique index on body.reviewQr.token forbids reusing the old token.
    reviewInvite: mintReviewInvite(),
    session,
  });
  return { body, numbers: { receiptNumber: number } };
}

export async function replaceActiveDocuments(params: {
  salesInstanceId: Types.ObjectId;
  session: ClientSession;
}): Promise<void> {
  const { salesInstanceId, session } = params;
  const now = new Date();

  // The bill sorts before the receipt so the replacement receipt carries the
  // replacement bill number when a bill exists.
  const activeDocuments = await CustomerDocument.find({
    salesInstanceId,
    status: "active",
  })
    .select("kind number +linkedUserId")
    .sort({ kind: 1 })
    .session(session)
    .lean<ActiveDocumentSnapshot[]>();
  if (activeDocuments.length === 0) return;

  const instance = await SalesInstance.findById(salesInstanceId)
    .select(
      "businessId salesPointId dailyReferenceNumber billNumber receiptNumber",
    )
    .session(session)
    .lean<ReplacementSalesInstance | null>();
  if (!instance) {
    throw new Error("Sales instance not found for document replacement!");
  }

  let activeNumbers: ActiveNumbers = {
    billNumber: instance.billNumber,
    receiptNumber: instance.receiptNumber,
  };

  for (const prior of activeDocuments) {
    const number = await allocateDocumentNumber({
      businessId: instance.businessId,
      kind: prior.kind,
      session,
    });
    const replacement = await buildReplacementContent({
      prior,
      number,
      instance,
      salesInstanceId,
      activeNumbers,
      now,
      session,
    });
    activeNumbers = { ...activeNumbers, ...replacement.numbers };

    const superseded = await CustomerDocument.updateOne(
      { _id: prior._id, status: "active" },
      {
        $set: {
          status: "superseded",
          supersededByNumber: number,
        },
      },
      { session },
    );
    if (superseded.modifiedCount !== 1) {
      throw new Error("Failed to supersede the prior customer document!");
    }

    await CustomerDocument.insertMany(
      [
        buildCustomerDocumentRecord({
          businessId: instance.businessId,
          salesInstanceId,
          kind: prior.kind,
          number,
          dailyReferenceNumber: instance.dailyReferenceNumber,
          supersedesNumber: prior.number,
          linkedUserId: prior.linkedUserId,
          body: replacement.body,
        }),
      ],
      { session, ordered: true },
    );
  }

  const updates: ActiveNumbers = {};
  if (
    activeNumbers.billNumber !== instance.billNumber &&
    activeNumbers.billNumber != null
  ) {
    updates.billNumber = activeNumbers.billNumber;
  }
  if (
    activeNumbers.receiptNumber !== instance.receiptNumber &&
    activeNumbers.receiptNumber != null
  ) {
    updates.receiptNumber = activeNumbers.receiptNumber;
  }
  if (Object.keys(updates).length > 0) {
    const updated = await SalesInstance.updateOne(
      { _id: salesInstanceId },
      { $set: updates },
      { session },
    );
    if (updated.matchedCount !== 1) {
      throw new Error("Failed to update active sales instance document numbers!");
    }
  }
}
