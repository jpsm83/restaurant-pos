/**
 * Manager-and-above forwarding of an issued paid customer bill or receipt.
 *
 * Sends the active frozen snapshot to a customer email as a forwarded copy,
 * keeping the same number and body. The snapshot, sequences, and replacement
 * state are never written. The forward act appends an audit entry with the
 * document kind, number, and recipient, then dispatches the email best-effort
 * so an email failure never rolls back the audit or blocks the act.
 */
import type { Types } from "mongoose";
import type { DocumentKind } from "restaurant-pos-packages/enums";
import type { ICustomerBill } from "restaurant-pos-packages/interfaces/ICustomerBill";
import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";
import { meetsBusinessLayer } from "../access/requireBusinessLayer.ts";
import { resolveEffectiveAccess } from "../access/resolveEffectiveAccess.ts";
import { appendAuditEntry } from "../audit/appendAuditEntry.ts";
import {
  AUDIT_ACT_KINDS,
  AUDIT_ACTOR_KINDS,
  AUDIT_TARGET_KINDS,
} from "../audit/auditCatalogue.ts";
import CustomerDocument from "../models/customerDocument.ts";
import SalesInstance from "../models/salesInstance.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import {
  resolveCustomerDocumentEmailRecipient,
  sendCustomerDocumentCopyEmail,
} from "./documentCopyEmail.ts";

export type ForwardCustomerDocumentFailureReason =
  | "not_found"
  | "forbidden"
  | "not_paid"
  | "not_issued"
  | "audit_failed";

export type ForwardCustomerDocumentResult =
  | {
      ok: true;
      salesInstanceId: Types.ObjectId;
      kind: DocumentKind;
      number: number;
      recipient: string;
    }
  | { ok: false; reason: ForwardCustomerDocumentFailureReason };

export async function forwardCustomerDocument(params: {
  salesInstanceId: Types.ObjectId;
  actorUserId: Types.ObjectId;
  kind: DocumentKind;
  email: string;
  now?: Date;
}): Promise<ForwardCustomerDocumentResult> {
  const instance = await SalesInstance.findOne(
    withSoftDeleteFilter({ _id: params.salesInstanceId }),
  )
    .select("businessId salesInstanceStatus")
    .lean<{
      _id: Types.ObjectId;
      businessId: Types.ObjectId;
      salesInstanceStatus?: string;
    } | null>();
  if (!instance) return { ok: false, reason: "not_found" };

  const access = await resolveEffectiveAccess({
    userId: params.actorUserId.toString(),
    businessId: instance.businessId.toString(),
  });
  if (!meetsBusinessLayer(access, "manager")) {
    return { ok: false, reason: "forbidden" };
  }

  // Only a fully settled tab has an issued paid document to forward.
  if (instance.salesInstanceStatus !== "Closed") {
    return { ok: false, reason: "not_paid" };
  }

  const snapshot = await CustomerDocument.findOne({
    salesInstanceId: instance._id,
    kind: params.kind,
    status: "active",
  })
    .select("number body supersedesNumber")
    .lean<{
      number: number;
      body: ICustomerBill | ICustomerReceipt;
      supersedesNumber?: number;
    } | null>();
  if (!snapshot) return { ok: false, reason: "not_issued" };
  const document: ICustomerBill | ICustomerReceipt =
    snapshot.supersedesNumber != null
      ? { ...snapshot.body, supersedesNumber: snapshot.supersedesNumber }
      : snapshot.body;

  const recipient = await resolveCustomerDocumentEmailRecipient(params.email);

  const appended = await appendAuditEntry({
    actor: { kind: AUDIT_ACTOR_KINDS.USER, id: params.actorUserId },
    actKind: AUDIT_ACT_KINDS.CUSTOMER_DOCUMENT_FORWARDED,
    target: { kind: AUDIT_TARGET_KINDS.SALES_INSTANCE, id: instance._id },
    businessId: instance.businessId,
    occurredAt: params.now ?? new Date(),
    payload: {
      kind: params.kind,
      number: snapshot.number,
      recipient: recipient.email,
    },
  });
  if (!appended.success) return { ok: false, reason: "audit_failed" };

  void sendCustomerDocumentCopyEmail({
    businessId: instance.businessId,
    recipient,
    document,
    forwarded: true,
  }).catch((error) => {
    console.error("[documents] forwarded customer document email failed:", error);
  });

  return {
    ok: true,
    salesInstanceId: instance._id,
    kind: params.kind,
    number: snapshot.number,
    recipient: recipient.email,
  };
}
