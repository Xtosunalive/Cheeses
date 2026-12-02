import { cn } from "@/lib/cn";
import { X } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import { Button } from "./Button";

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  maxWidthClass?: string;
  testId?: string;
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  maxWidthClass = "max-w-[540px]",
  testId,
}: DialogProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <dialog
      open
      className="fixed inset-0 z-50 m-0 flex h-full w-full max-h-none max-w-none items-center justify-center border-0 bg-black/40 p-4 text-[var(--text-primary)]"
      aria-modal="true"
      aria-label={title}
      data-testid={testId}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className={cn(
          "w-full rounded-[10px] border-hairline bg-[var(--surface-elevated)] shadow-lg flex flex-col max-h-[88vh]",
          maxWidthClass,
        )}
      >
        <div className="flex items-start justify-between gap-3 px-5 py-3.5 border-b-hairline">
          <div className="min-w-0">
            <h2 className="t-16 font-semibold text-[var(--text-primary)]">{title}</h2>
            {description ? (
              <p className="mt-1 t-12 text-[var(--text-secondary)]">{description}</p>
            ) : null}
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="关闭对话框">
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="overflow-y-auto px-5 py-4 flex-1">{children}</div>

        {footer ? (
          <div className="flex items-center justify-end gap-2 px-5 py-3 border-t-hairline bg-[var(--surface-panel)] rounded-b-[10px]">
            {footer}
          </div>
        ) : null}
      </div>
    </dialog>
  );
}
