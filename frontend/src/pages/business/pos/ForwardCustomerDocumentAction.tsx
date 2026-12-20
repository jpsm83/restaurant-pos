/**
 * Manager-and-above forwarding action and dialog for an issued paid customer
 * document. Owns access gating, email validation, the forward mutation, and
 * the dialog state; the document view only places the action and its success
 * feedback.
 */
import { type FormEvent, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DocumentKind } from "restaurant-pos-packages/enums";
import { forwardCustomerDocumentBodySchema } from "restaurant-pos-packages/schemas/customerDocuments";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ModalDialog } from "@/components/ui-kit/ModalDialog";
import { useErrorMessage } from "@/i18n/errorCopy";
import { useVenueAccess } from "@/services/employees/employeesService";
import { useForwardCustomerDocumentMutation } from "@/services/salesInstances/staffTabsService";
import { asServiceRequestError } from "@/services/serviceErrors";

export interface CustomerDocumentForwardTarget {
  businessId: string;
  salesInstanceId: string;
}

type ForwardCustomerDocumentActionProps = {
  target: CustomerDocumentForwardTarget;
  kind: DocumentKind;
  number: number;
  onForwardedChange: (sent: boolean) => void;
};

export function ForwardCustomerDocumentAction({
  target,
  kind,
  number,
  onForwardedChange,
}: ForwardCustomerDocumentActionProps) {
  const { t } = useTranslation("business");
  const resolveError = useErrorMessage();
  const emailInputId = useId();
  const { canManage } = useVenueAccess(target.businessId);
  const forwardMutation = useForwardCustomerDocumentMutation(
    target.salesInstanceId,
  );
  const forwardFailure = asServiceRequestError(forwardMutation.error);

  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [emailInvalid, setEmailInvalid] = useState(false);
  const identity = `${kind}:${target.salesInstanceId}:${number}`;
  const [renderedIdentity, setRenderedIdentity] = useState(identity);
  if (renderedIdentity !== identity) {
    setRenderedIdentity(identity);
    setOpen(false);
    setEmail("");
    setEmailInvalid(false);
  }

  if (!canManage) return null;

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setEmail("");
      setEmailInvalid(false);
      forwardMutation.reset();
    }
    setOpen(nextOpen);
  };

  const submitForward = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = forwardCustomerDocumentBodySchema.safeParse({
      kind,
      email,
    });
    if (!parsed.success) {
      forwardMutation.reset();
      setEmailInvalid(true);
      return;
    }
    setEmailInvalid(false);
    forwardMutation.mutate(parsed.data, {
      onSuccess: () => {
        setOpen(false);
        setEmail("");
        onForwardedChange(true);
      },
    });
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          forwardMutation.reset();
          onForwardedChange(false);
          setOpen(true);
        }}
      >
        {t("pos.workspace.forwardCopy")}
      </Button>
      <ModalDialog
        open={open}
        onOpenChange={handleOpenChange}
        title={t("pos.workspace.forwardDialogTitle")}
        description={t("pos.workspace.forwardDialogDescription")}
      >
        <form
          className="mt-4 space-y-3"
          noValidate
          onSubmit={submitForward}
        >
          <div className="space-y-2">
            <Label htmlFor={emailInputId}>
              {t("pos.workspace.forwardEmailLabel")}
            </Label>
            <Input
              id={emailInputId}
              type="email"
              placeholder={t("pos.workspace.forwardEmailPlaceholder")}
              value={email}
              disabled={forwardMutation.isPending}
              onChange={(event) => {
                setEmail(event.target.value);
                forwardMutation.reset();
                setEmailInvalid(false);
              }}
            />
          </div>
          {emailInvalid ? (
            <Alert tone="error">
              {t("pos.workspace.forwardEmailInvalid")}
            </Alert>
          ) : null}
          {forwardFailure ? (
            <Alert tone="error">{resolveError(forwardFailure)}</Alert>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={forwardMutation.isPending}
              onClick={() => handleOpenChange(false)}
            >
              {t("pos.workspace.forwardCancel")}
            </Button>
            <Button type="submit" disabled={forwardMutation.isPending}>
              {forwardMutation.isPending
                ? t("pos.workspace.forwardSending")
                : t("pos.workspace.forwardSend")}
            </Button>
          </div>
        </form>
      </ModalDialog>
    </>
  );
}
