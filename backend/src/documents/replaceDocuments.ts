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
import { allocateDocumentNumber } from "./documentSequence.ts";
import { mintReviewInvite } from "./reviewQr.ts";

interface ActiveDocumentSnapshot {
  _id: Types.ObjectId;
  kind: DocumentKind;
  number: number;
  linkedUserId?: Types.ObjectId;
}

export interface ReplaceActiveDocumentsParams {
  salesInstanceId: Types.ObjectId;
  session: ClientSession;
  now?: Date;
}

export interface ReplacedDocument {
  kind: DocumentKind;
  previousNumber: number;
  number: number;
}

export async function replaceActiveDocuments(
  params: ReplaceActiveDocumentsParams,
): Promise<ReplacedDocument[]> {
  const { salesInstanceId, session } = params;
  const now = params.now ?? new Date();

  const activeDocuments = await CustomerDocument.find({
    salesInstanceId,
    status: "active",
  })
    .select("kind number +linkedUserId")
    .sort({ kind: 1 })
    .session(session)
    .lean<ActiveDocumentSnapshot[]>();
  if (activeDocuments.length === 0) return [];

  const instance = await SalesInstance.findById(salesInstanceId)
    .select(
      "businessId salesPointId dailyReferenceNumber billNumber receiptNumber",
    )
    .session(session)
    .lean<{
      businessId: Types.ObjectId;
      salesPointId?: Types.ObjectId;
      dailyReferenceNumber?: number;
      billNumber?: number;
      receiptNumber?: number;
    } | null>();
  if (!instance) {
    throw new Error("Sales instance not found for document replacement!");
  }

  // Process the bill before the receipt so the replacement receipt carries
  // the replacement bill number when a bill exists.
  const ordered = [...activeDocuments].sort((a, b) =>
    a.kind === b.kind ? a.number - b.number : a.kind === "bill" ? -1 : 1,
  );
  let activeBillNumber = instance.billNumber;
  let activeReceiptNumber = instance.receiptNumber;
  const replaced: ReplacedDocument[] = [];

  for (const prior of ordered) {
    const number = await allocateDocumentNumber({
      businessId: instance.businessId,
      kind: prior.kind,
      session,
    });

    let body: ICustomerBill | ICustomerReceipt;
    if (prior.kind === "bill") {
      activeBillNumber = number;
      const bill = await buildCustomerBill({
        salesInstance: {
          _id: salesInstanceId,
          businessId: instance.businessId,
          salesPointId: instance.salesPointId,
          billNumber: number,
          billRequestedAt: now,
        },
        copyKind: "reprint",
        session,
      });
      body = { ...bill, supersedesNumber: prior.number };
    } else {
      activeReceiptNumber = number;
      const receipt = await buildCustomerReceipt({
        salesInstance: {
          _id: salesInstanceId,
          businessId: instance.businessId,
          salesPointId: instance.salesPointId,
          billNumber: activeBillNumber,
          receiptNumber: number,
        },
        issuedAt: now,
        copyKind: "reprint",
        reviewInvite: mintReviewInvite(),
        session,
      });
      body = { ...receipt, supersedesNumber: prior.number };
    }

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
        {
          businessId: instance.businessId,
          salesInstanceId,
          kind: prior.kind,
          number,
          status: "active",
          issuedAt: new Date(body.issuedAt),
          workDay: body.workDay,
          timezone: body.timezone,
          dailyReferenceNumber: instance.dailyReferenceNumber,
          supersedesNumber: prior.number,
          ...(prior.kind === "receipt" && prior.linkedUserId
            ? { linkedUserId: prior.linkedUserId }
            : {}),
          body,
        },
      ],
      { session, ordered: true },
    );

    replaced.push({
      kind: prior.kind,
      previousNumber: prior.number,
      number,
    });
  }

  const updates: Record<string, number> = {};
  if (activeBillNumber !== instance.billNumber && activeBillNumber != null) {
    updates.billNumber = activeBillNumber;
  }
  if (
    activeReceiptNumber !== instance.receiptNumber &&
    activeReceiptNumber != null
  ) {
    updates.receiptNumber = activeReceiptNumber;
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

  return replaced;
}
