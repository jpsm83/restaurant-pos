import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { ModalDialog } from "@/components/ui-kit/ModalDialog";

type UnsavedChangesDialogProps = {
  open: boolean;
  onStay: () => void;
  onLeave: () => void;
  title?: string;
  description?: string;
  stayLabel?: string;
  leaveLabel?: string;
  isLeaving?: boolean;
  className?: string;
};

/**
 * Reusable "unsaved changes" confirmation dialog.
 * Parent controls `open`; callbacks define Stay/Leave behavior per page flow.
 */
export function UnsavedChangesDialog({
  open,
  onStay,
  onLeave,
  title,
  description,
  stayLabel,
  leaveLabel,
  isLeaving = false,
  className,
}: UnsavedChangesDialogProps) {
  const { t } = useTranslation("common");
  const resolvedTitle = title ?? t("unsavedChanges.title");
  const resolvedDescription = description ?? t("unsavedChanges.description");
  const resolvedStayLabel = stayLabel ?? t("unsavedChanges.stay");
  const resolvedLeaveLabel = leaveLabel ?? t("unsavedChanges.leave");

  return (
    <ModalDialog
      open={open}
      className={className}
      title={resolvedTitle}
      description={resolvedDescription}
      onOpenChange={(nextOpen) => {
        // Dismiss (escape / outside click) maps to "stay" to keep navigation intent explicit.
        if (!nextOpen) onStay();
      }}
    >
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" onClick={onStay}>
          {resolvedStayLabel}
        </Button>
        <Button type="button" variant="destructive" onClick={onLeave} disabled={isLeaving}>
          {isLeaving
            ? (leaveLabel ?? t("unsavedChanges.leaving"))
            : resolvedLeaveLabel}
        </Button>
      </div>
    </ModalDialog>
  );
}
