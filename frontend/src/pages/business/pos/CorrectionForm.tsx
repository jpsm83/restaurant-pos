/**
 * Manager correction form for one sent bill line: void, invitation, or
 * percentage manual discount, each with a closed-catalogue operational
 * reason (a note only with the Other reason). Mounted fresh for the line
 * and act being corrected, so its fields and mutation errors start clean;
 * a backend refusal keeps the form open with the workspace intact behind
 * it. The server repeats the layer and bill-edit-window checks.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useErrorMessage } from "@/i18n/errorCopy";
import {
  useApplyManualDiscountMutation,
  useInviteSentOrderMutation,
  useVoidSentOrderMutation,
} from "@/services/orders/ordersService";
import { ServiceRequestError } from "@/services/serviceErrors";
import {
  OPERATIONAL_REASON_ACTS,
  OPERATIONAL_REASON_CATALOGUES,
  type OperationalReasonAct,
} from "restaurant-pos-packages/operationalReasons";

/** The correction acts a manager can apply to a sent line. */
export type CorrectionKind = "Void" | "Invitation" | "Discount";

const CORRECTION_ACTS: Record<CorrectionKind, OperationalReasonAct> = {
  Void: OPERATIONAL_REASON_ACTS.VOID,
  Invitation: OPERATIONAL_REASON_ACTS.INVITATION,
  Discount: OPERATIONAL_REASON_ACTS.MANUAL_DISCOUNT,
};

function failureOf(error: unknown): ServiceRequestError | null {
  return error instanceof ServiceRequestError ? error : null;
}

export interface CorrectionFormProps {
  salesInstanceId: string;
  orderId: string;
  kind: CorrectionKind;
  onClose: () => void;
}

export default function CorrectionForm({
  salesInstanceId,
  orderId,
  kind,
  onClose,
}: CorrectionFormProps) {
  const { t } = useTranslation("business");
  const resolveError = useErrorMessage();

  const voidMutation = useVoidSentOrderMutation(salesInstanceId);
  const inviteMutation = useInviteSentOrderMutation(salesInstanceId);
  const discountMutation = useApplyManualDiscountMutation(salesInstanceId);
  const correctionMutations = [voidMutation, inviteMutation, discountMutation];

  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [discountPercentage, setDiscountPercentage] = useState("");

  const discountPercentageValue = Number(discountPercentage);
  const discountPercentageValid =
    Number.isFinite(discountPercentageValue) &&
    discountPercentageValue > 0 &&
    discountPercentageValue <= 100;

  const correctionFailure =
    correctionMutations
      .map((mutation) => failureOf(mutation.error))
      .find((failure): failure is ServiceRequestError => failure !== null) ??
    null;

  const submitCorrection = (event: React.FormEvent) => {
    event.preventDefault();
    if (!reason) return;
    const resolvedReason = {
      reasonCode: reason,
      ...(reason === "other" && note.trim()
        ? { reasonNote: note.trim() }
        : {}),
    };
    if (kind === "Discount") {
      if (!discountPercentageValid) return;
      discountMutation.mutate(
        {
          orderId,
          body: {
            discountPercentage: discountPercentageValue,
            ...resolvedReason,
          },
        },
        { onSuccess: onClose },
      );
      return;
    }
    const mutation = kind === "Void" ? voidMutation : inviteMutation;
    mutation.mutate(
      { orderId, body: resolvedReason },
      { onSuccess: onClose },
    );
  };

  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={submitCorrection}
    >
      {kind === "Discount" ? (
        <div className="space-y-1">
          <Label htmlFor={`correction-discount-${orderId}`}>
            {t("pos.workspace.discountPercentage")}
          </Label>
          <Input
            id={`correction-discount-${orderId}`}
            type="number"
            step="any"
            inputMode="decimal"
            value={discountPercentage}
            onChange={(event) => setDiscountPercentage(event.target.value)}
          />
        </div>
      ) : null}
      <div className="space-y-1">
        <Label htmlFor={`correction-reason-${orderId}`}>
          {t("pos.workspace.correctionReason")}
        </Label>
        <Select
          value={reason || undefined}
          onValueChange={setReason}
        >
          <SelectTrigger
            id={`correction-reason-${orderId}`}
            className="min-w-48"
          >
            <SelectValue
              placeholder={t("pos.workspace.correctionSelectReason")}
            />
          </SelectTrigger>
          <SelectContent>
            {OPERATIONAL_REASON_CATALOGUES[CORRECTION_ACTS[kind]]
              .filter((entry) => !entry.retired)
              .map((entry) => (
                <SelectItem key={entry.code} value={entry.code}>
                  {t(`pos.workspace.reasons.${entry.code}`)}
                </SelectItem>
              ))}
          </SelectContent>
        </Select>
      </div>
      {reason === "other" ? (
        <div className="space-y-1">
          <Label htmlFor={`correction-note-${orderId}`}>
            {t("pos.workspace.correctionReasonNote")}
          </Label>
          <Input
            id={`correction-note-${orderId}`}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
      ) : null}
      <Button
        type="submit"
        disabled={
          !reason ||
          (kind === "Discount" && !discountPercentageValid) ||
          correctionMutations.some((mutation) => mutation.isPending)
        }
      >
        {t("pos.workspace.applyCorrection")}
      </Button>
      <Button type="button" variant="outline" onClick={onClose}>
        {t("pos.workspace.cancelCorrection")}
      </Button>
      {correctionFailure ? (
        <Alert tone="error" className="w-full">
          {resolveError(correctionFailure)}
        </Alert>
      ) : null}
    </form>
  );
}
