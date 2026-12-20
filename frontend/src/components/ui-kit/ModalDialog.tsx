import { type ReactNode, useId } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";

import { cn } from "@/lib/utils";

type ModalDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description: ReactNode;
  children: ReactNode;
  className?: string;
};

/**
 * Shared non-modal dialog shell for app dialogs: themed backdrop, centered
 * content, accessible title/description wiring, and caller-owned body.
 */
export function ModalDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  className,
}: ModalDialogProps) {
  const descriptionId = useId();

  return (
    <DialogPrimitive.Root open={open} modal={false} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        {/* Radix omits Dialog.Overlay when modal={false}; this layer avoids RemoveScroll. */}
        <div className="fixed inset-0 z-overlay bg-overlay" aria-hidden />
        <DialogPrimitive.Content
          aria-describedby={descriptionId}
          className={cn(
            "fixed left-1/2 top-1/2 z-modal dialog-width max-w-md -translate-x-1/2 -translate-y-1/2 rounded-md border border-border bg-popover p-5 shadow-lg outline-none",
            className,
          )}
        >
          <DialogPrimitive.Title className="text-base font-semibold text-popover-foreground">
            {title}
          </DialogPrimitive.Title>
          <DialogPrimitive.Description
            id={descriptionId}
            className="mt-2 text-sm text-muted-foreground"
          >
            {description}
          </DialogPrimitive.Description>
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
