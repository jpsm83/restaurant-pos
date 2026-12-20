/**
 * Machine error code → localized copy.
 *
 * Services emit a `ServiceFailure` code; this map decides which namespace/key
 * explains it. UI surfaces call `useErrorMessage` (or the pure
 * `resolveErrorMessage`) instead of branching on server strings.
 */
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { NAMESPACES } from "./config";
import {
  makeServiceErrorCode,
  SERVICE_ERROR_OUTCOMES,
  SERVICE_OPERATIONS,
  type ServiceErrorCode,
  type ServiceErrorOutcome,
  type ServiceFailure,
  type ServiceOperation,
} from "@/services/serviceErrors";

export type ErrorCopyNamespace = (typeof NAMESPACES)[number];

export interface ErrorCopy {
  namespace: ErrorCopyNamespace;
  key: string;
  values: Record<string, unknown>;
}

export type ErrorCopyTemplate = {
  namespace: ErrorCopyNamespace;
  key: string;
  values?: (failure: ServiceFailure) => Record<string, unknown>;
};

export type ErrorTranslator = (
  key: string,
  options?: Record<string, unknown>,
) => string;

const GENERIC_OUTCOME_COPY: Record<ServiceErrorOutcome, ErrorCopyTemplate> = {
  validation: {
    namespace: "errors",
    key: "api.validation",
    values: (failure) => ({
      count: Math.max(1, failure.fieldErrors?.length ?? 0),
    }),
  },
  badRequest: { namespace: "errors", key: "api.badRequest" },
  unauthorized: { namespace: "errors", key: "api.unauthorized" },
  forbidden: { namespace: "errors", key: "api.forbidden" },
  notFound: { namespace: "errors", key: "api.notFound" },
  accountNotFound: { namespace: "errors", key: "api.notFound" },
  conflict: { namespace: "errors", key: "api.conflict" },
  rateLimited: { namespace: "errors", key: "api.rateLimited" },
  internal: { namespace: "errors", key: "api.internal" },
  transport: { namespace: "errors", key: "api.transport" },
};

const OVERRIDES: Partial<Record<ServiceErrorCode, ErrorCopyTemplate>> = {
  "signIn.unauthorized": { namespace: "auth", key: "api.invalidCredentials" },
  "signUp.conflict": { namespace: "auth", key: "api.emailInUse" },
  "googleAuth.unauthorized": { namespace: "auth", key: "api.googleAuthFailed" },
  "googleAuth.badRequest": { namespace: "auth", key: "api.googleAuthFailed" },
  "googleAuth.forbidden": { namespace: "auth", key: "api.googleAuthFailed" },
  "googleAuth.conflict": {
    namespace: "auth",
    key: "api.googleEmailConflict",
  },
  "googleAuth.accountNotFound": {
    namespace: "auth",
    key: "api.googleAccountNotFound",
  },
  "googleAuth.notFound": { namespace: "auth", key: "api.googleAuthFailed" },
  "googleAuth.validation": { namespace: "auth", key: "api.googleAuthFailed" },
  "googleAuth.internal": { namespace: "auth", key: "api.googleAuthFailed" },
  "googleAuth.transport": { namespace: "auth", key: "api.googleAuthFailed" },
  "confirmEmail.validation": {
    namespace: "auth",
    key: "api.invalidConfirmationLink",
  },
  "confirmEmail.badRequest": {
    namespace: "auth",
    key: "api.invalidConfirmationLink",
  },
  "confirmEmail.notFound": {
    namespace: "auth",
    key: "api.invalidConfirmationLink",
  },
  "resendConfirmation.unauthorized": {
    namespace: "auth",
    key: "api.signInRequired",
  },
  /**
   * The authenticated resend endpoint only returns 400 for an account whose
   * email is already verified; validation failures use the `validation` code.
   */
  "resendConfirmation.badRequest": {
    namespace: "auth",
    key: "api.emailAlreadyVerified",
  },
  "emailChange.unauthorized": {
    namespace: "auth",
    key: "api.currentPasswordIncorrect",
  },
  "emailChange.conflict": {
    namespace: "auth",
    key: "api.emailInUse",
  },
  "emailChange.validation": {
    namespace: "auth",
    key: "api.invalidNewEmail",
  },
  "emailChange.badRequest": {
    namespace: "auth",
    key: "api.invalidNewEmail",
  },
  "emailChange.notFound": {
    namespace: "auth",
    key: "api.emailChangeFailed",
  },
  "emailChange.internal": {
    namespace: "auth",
    key: "api.emailChangeFailed",
  },
  "emailChange.transport": {
    namespace: "auth",
    key: "api.emailChangeFailed",
  },
  "emailChange.rateLimited": {
    namespace: "auth",
    key: "api.emailChangeCooldown",
  },
  "confirmEmailChange.validation": {
    namespace: "auth",
    key: "api.invalidEmailChangeLink",
  },
  "confirmEmailChange.badRequest": {
    namespace: "auth",
    key: "api.invalidEmailChangeLink",
  },
  "confirmEmailChange.notFound": {
    namespace: "auth",
    key: "api.invalidEmailChangeLink",
  },
  "confirmEmailChange.conflict": {
    namespace: "auth",
    key: "api.emailInUse",
  },
  "passwordChange.unauthorized": {
    namespace: "auth",
    key: "api.signInRequired",
  },
  "passwordChange.internal": {
    namespace: "auth",
    key: "api.passwordChangeFailed",
  },
  "passwordChange.transport": {
    namespace: "auth",
    key: "api.passwordChangeFailed",
  },
  "passwordReset.validation": {
    namespace: "auth",
    key: "api.invalidResetLink",
  },
  "passwordReset.badRequest": {
    namespace: "auth",
    key: "api.invalidResetLink",
  },
  "passwordReset.notFound": {
    namespace: "auth",
    key: "api.invalidResetLink",
  },
  "businessFetch.notFound": {
    namespace: "business",
    key: "errors.notFound",
  },
  "businessUpdate.conflict": {
    namespace: "business",
    key: "errors.updateConflict",
  },
  "businessContactVerification.badRequest": {
    namespace: "business",
    key: "profileSettings.core.emailVerification.noEmail",
  },
  "businessContactVerification.internal": {
    namespace: "business",
    key: "profileSettings.core.emailVerification.requestFailure",
  },
  "businessContactVerification.transport": {
    namespace: "business",
    key: "profileSettings.core.emailVerification.requestFailure",
  },
  "companyUpdate.conflict": {
    namespace: "business",
    key: "errors.companyConflict",
  },
  "companyUpdate.forbidden": {
    namespace: "business",
    key: "errors.companyForbidden",
  },
  "companyUpdate.notFound": {
    namespace: "business",
    key: "errors.companyNotFound",
  },
  "profilePhotoDelete.badRequest": {
    namespace: "customer",
    key: "profile.photo.removeError",
  },
  "profilePhotoDelete.internal": {
    namespace: "customer",
    key: "profile.photo.removeError",
  },
  "profilePhotoDelete.transport": {
    namespace: "customer",
    key: "profile.photo.removeError",
  },
  "modeLoad.unauthorized": { namespace: "auth", key: "api.signInRequired" },
  "modeSave.forbidden": { namespace: "mode", key: "errors.notAllowed" },
  // Workspace writes name the likely refusal cause on badRequest; conflict
  // and validation keep their distinct generic outcome copy.
  "draftOrderCreate.badRequest": {
    namespace: "business",
    key: "pos.workspace.errors.createFailed",
  },
  "draftOrderEdit.badRequest": {
    namespace: "business",
    key: "pos.workspace.errors.editFailed",
  },
  "draftOrderRemove.badRequest": {
    namespace: "business",
    key: "pos.workspace.errors.removeFailed",
  },
  "batchSend.badRequest": {
    namespace: "business",
    key: "pos.workspace.errors.sendFailed",
  },
  "orderVoid.badRequest": {
    namespace: "business",
    key: "pos.workspace.errors.voidFailed",
  },
  "orderInvitation.badRequest": {
    namespace: "business",
    key: "pos.workspace.errors.invitationFailed",
  },
  "sentOrderCancel.badRequest": {
    namespace: "business",
    key: "pos.workspace.errors.cancelFailed",
  },
  "manualDiscount.badRequest": {
    namespace: "business",
    key: "pos.workspace.errors.discountFailed",
  },
  // Settled/day-closed bill edits conflict (409); refreshing cannot fix
  // them, so correction conflicts name the reopen-the-day remedy instead
  // of the generic refresh copy.
  "orderVoid.conflict": {
    namespace: "business",
    key: "pos.workspace.errors.billEditConflict",
  },
  "orderInvitation.conflict": {
    namespace: "business",
    key: "pos.workspace.errors.billEditConflict",
  },
  "sentOrderCancel.conflict": {
    namespace: "business",
    key: "pos.workspace.errors.billEditConflict",
  },
  "manualDiscount.conflict": {
    namespace: "business",
    key: "pos.workspace.errors.billEditConflict",
  },
  // Pay-screen acts: a payment refusal names the likely cause, and a 403
  // from either closing act is the responsible-only close rule (the
  // payments route also refuses off-duty actors with 403, so the copy
  // covers both).
  "paymentRecord.badRequest": {
    namespace: "business",
    key: "pos.workspace.errors.paymentFailed",
  },
  "paymentRecord.conflict": {
    namespace: "business",
    key: "pos.workspace.errors.paymentFailed",
  },
  "paymentRecord.forbidden": {
    namespace: "business",
    key: "pos.workspace.errors.notResponsibleClose",
  },
  "billRequest.badRequest": {
    namespace: "business",
    key: "pos.workspace.errors.billRequestFailed",
  },
  "billRequest.conflict": {
    namespace: "business",
    key: "pos.workspace.errors.billRequestFailed",
  },
  "billDocumentFetch.conflict": {
    namespace: "business",
    key: "pos.workspace.errors.billDocumentFailed",
  },
  "billDocumentFetch.notFound": {
    namespace: "business",
    key: "pos.workspace.errors.billDocumentFailed",
  },
  "billDocumentFetch.forbidden": {
    namespace: "business",
    key: "pos.workspace.errors.billDocumentFailed",
  },
  "receiptDocumentFetch.conflict": {
    namespace: "business",
    key: "pos.workspace.errors.receiptDocumentFailed",
  },
  "receiptDocumentFetch.notFound": {
    namespace: "business",
    key: "pos.workspace.errors.receiptDocumentFailed",
  },
  "receiptDocumentFetch.forbidden": {
    namespace: "business",
    key: "pos.workspace.errors.receiptDocumentFailed",
  },
  "customerReceiptEmail.validation": {
    namespace: "business",
    key: "pos.workspace.errors.customerReceiptEmailFailed",
  },
  "customerReceiptEmail.badRequest": {
    namespace: "business",
    key: "pos.workspace.errors.customerReceiptEmailFailed",
  },
  "customerReceiptEmail.notFound": {
    namespace: "business",
    key: "pos.workspace.errors.customerReceiptEmailNotFound",
  },
  "customerReceiptEmail.conflict": {
    namespace: "business",
    key: "pos.workspace.errors.customerReceiptEmailConflict",
  },
  "customerReceiptEmail.forbidden": {
    namespace: "business",
    key: "pos.workspace.errors.customerReceiptEmailForbidden",
  },
  "customerDocumentForward.validation": {
    namespace: "business",
    key: "pos.workspace.errors.forwardDocumentFailed",
  },
  "customerDocumentForward.badRequest": {
    namespace: "business",
    key: "pos.workspace.errors.forwardDocumentFailed",
  },
  "customerDocumentForward.notFound": {
    namespace: "business",
    key: "pos.workspace.errors.forwardDocumentNotFound",
  },
  "customerDocumentForward.conflict": {
    namespace: "business",
    key: "pos.workspace.errors.forwardDocumentConflict",
  },
  "customerDocumentForward.forbidden": {
    namespace: "business",
    key: "pos.workspace.errors.forwardDocumentForbidden",
  },
  "customerDocumentForward.internal": {
    namespace: "business",
    key: "pos.workspace.errors.forwardDocumentFailed",
  },
  "customerDocumentForward.transport": {
    namespace: "business",
    key: "pos.workspace.errors.forwardDocumentFailed",
  },
  "zeroOwedClose.badRequest": {
    namespace: "business",
    key: "pos.workspace.errors.closeFailed",
  },
  "zeroOwedClose.conflict": {
    namespace: "business",
    key: "pos.workspace.errors.closeFailed",
  },
  "zeroOwedClose.forbidden": {
    namespace: "business",
    key: "pos.workspace.errors.notResponsibleClose",
  },
  // Receiver-pull transfer acts: a 403 is the responsible/on-duty rule (or
  // the manager rule for sent pulls), a 409 names the tab-state refusals
  // (source payments, Paid lines, closed tab), and a 400 is a stale pick.
  "transferOrders.badRequest": {
    namespace: "business",
    key: "pos.workspace.errors.transferFailed",
  },
  "transferOrders.validation": {
    namespace: "business",
    key: "pos.workspace.errors.transferFailed",
  },
  "transferOrders.notFound": {
    namespace: "business",
    key: "pos.workspace.errors.transferNotFound",
  },
  "transferOrders.forbidden": {
    namespace: "business",
    key: "pos.workspace.errors.transferForbidden",
  },
  "transferOrders.conflict": {
    namespace: "business",
    key: "pos.workspace.errors.transferConflict",
  },
};

/** Inbox actions explain a failed action; auth and not-found keep generic copy. */
const INBOX_ACTION_COPY: Partial<Record<ServiceOperation, string>> = {
  notificationsRead: "notifications.errors.read",
  notificationsReadAll: "notifications.errors.readAll",
  notificationsDelete: "notifications.errors.delete",
};

function inboxActionCopy(
  operation: ServiceOperation,
  outcome: ServiceErrorOutcome,
): ErrorCopyTemplate | undefined {
  if (outcome !== "internal" && outcome !== "transport") return undefined;
  const key = INBOX_ACTION_COPY[operation];
  return key ? { namespace: "common", key } : undefined;
}

function buildErrorCopyMap(): Record<ServiceErrorCode, ErrorCopyTemplate> {
  const map = {} as Record<ServiceErrorCode, ErrorCopyTemplate>;
  for (const operation of SERVICE_OPERATIONS) {
    for (const outcome of SERVICE_ERROR_OUTCOMES) {
      const code = makeServiceErrorCode(operation, outcome);
      map[code] =
        OVERRIDES[code] ??
        inboxActionCopy(operation, outcome) ??
        GENERIC_OUTCOME_COPY[outcome];
    }
  }
  return map;
}

/** One map entry per service operation × outcome. */
export const ERROR_COPY: Record<ServiceErrorCode, ErrorCopyTemplate> =
  buildErrorCopyMap();

const FALLBACK_COPY: ErrorCopyTemplate = GENERIC_OUTCOME_COPY.transport;

/**
 * True when a failure is the existing-account branch of a confirmation resend.
 * The API has no dedicated status for it, and this operation maps 400 to the
 * already-verified outcome, so pages must branch on the machine code.
 */
export function isAlreadyVerifiedFailure(
  failure: Pick<ServiceFailure, "code"> | null | undefined,
): boolean {
  return failure?.code === "resendConfirmation.badRequest";
}

/** Resolves a failure code to the localized namespace, key, and values. */
export type ErrorFailure = Pick<
  ServiceFailure,
  "code" | "status" | "fieldErrors"
>;

export function getErrorCopy(
  failure: ErrorFailure | null | undefined,
): ErrorCopy {
  const template =
    (failure && ERROR_COPY[failure.code]) || FALLBACK_COPY;
  return {
    namespace: template.namespace,
    key: template.key,
    values: template.values
      ? template.values({
          code: failure?.code ?? "session.transport",
          status: failure?.status,
          fieldErrors: failure?.fieldErrors ?? [],
        })
      : {},
  };
}

/** Pure resolver used by tests and non-React callers. */
export function resolveErrorMessage(
  failure: ErrorFailure | null | undefined,
  translate: ErrorTranslator,
): string {
  if (!failure) return "";
  const copy = getErrorCopy(failure);
  return translate(`${copy.namespace}:${copy.key}`, copy.values);
}

/**
 * The single resolver UI surfaces use. Subscribing through `useTranslation`
 * re-renders when the active language changes.
 */
export function useErrorMessage(): (
  failure: ErrorFailure | null | undefined,
) => string {
  const { t } = useTranslation();
  return useCallback(
    (failure) => resolveErrorMessage(failure, t as ErrorTranslator),
    [t],
  );
}
