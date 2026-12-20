/**
 * Customer document copy email delivery.
 *
 * Resolves an active User by the normalized recipient address (server-side
 * only, never returned as match information) and dispatches the frozen bill
 * or receipt body through the communications email rail as a best-effort copy.
 */
import type { ClientSession, Types } from "mongoose";
import { normalizeEmail } from "restaurant-pos-packages/schemas/primitives";
import dispatchEvent from "../communications/dispatchEvent.ts";
import User from "../models/user.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import {
  resolveAccountEmailLanguage,
  type AccountEmailLanguage,
} from "../auth/recipientLanguage.ts";
import type { ICustomerBill } from "restaurant-pos-packages/interfaces/ICustomerBill";
import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";
import { buildCustomerDocumentEmailContent } from "../communications/templates/customerDocumentTemplate.ts";

export interface CustomerDocumentEmailRecipient {
  email: string;
  linkedUserId?: Types.ObjectId;
  language: AccountEmailLanguage;
}

/** Resolve the normalized address and, when it matches, the active User. */
export async function resolveCustomerDocumentEmailRecipient(
  email: string,
  session?: ClientSession,
): Promise<CustomerDocumentEmailRecipient> {
  const normalized = normalizeEmail(email);
  let query = User.findOne(
    withSoftDeleteFilter({ "personalDetails.email": normalized }),
  ).select("_id languagePreference");
  if (session) query = query.session(session);
  const user = await query.lean<{
    _id: Types.ObjectId;
    languagePreference?: string | null;
  } | null>();

  return {
    email: normalized,
    ...(user ? { linkedUserId: user._id } : {}),
    language: resolveAccountEmailLanguage(user?.languagePreference),
  };
}

export interface SendCustomerDocumentCopyEmailParams {
  businessId: Types.ObjectId;
  recipient: CustomerDocumentEmailRecipient;
  document: ICustomerBill | ICustomerReceipt;
  forwarded?: boolean;
  idempotencyKey?: string;
}

/** Dispatch one best-effort customer document copy email. */
export async function sendCustomerDocumentCopyEmail(
  params: SendCustomerDocumentCopyEmailParams,
): Promise<void> {
  const content = buildCustomerDocumentEmailContent({
    document: params.document,
    language: params.recipient.language,
    ...(params.forwarded ? { forwarded: true } : {}),
  });

  await dispatchEvent(
    "CUSTOMER_DOCUMENT_COPY",
    {
      businessId: params.businessId,
      to: params.recipient.email,
      subject: content.subject,
      text: content.text,
      html: content.html,
    },
    {
      fireAndForget: true,
      ...(params.idempotencyKey
        ? { idempotencyKey: params.idempotencyKey }
        : {}),
    },
  );
}
