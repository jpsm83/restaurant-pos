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

  let activeBillNumber = instance.billNumber;
  let activeReceiptNumber = instance.receiptNumber;

  for (const prior of activeDocuments) {
    const number = await allocateDocumentNumber({
      businessId: instance.businessId,
      kind: prior.kind,
      session,
    });

    let body;
    if (prior.kind === "bill") {
      activeBillNumber = number;
      body = await buildCustomerBill({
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
    } else {
      activeReceiptNumber = number;
      body = await buildCustomerReceipt({
        salesInstance: {
          _id: salesInstanceId,
          businessId: instance.businessId,
          salesPointId: instance.salesPointId,
          billNumber: activeBillNumber,
          receiptNumber: number,
        },
        issuedAt: now,
        copyKind: "original",
        reviewInvite: mintReviewInvite(),
        session,
      });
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
}
