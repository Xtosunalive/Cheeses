import { Modal } from "antd";
import type { ReactNode } from "react";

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
  maxWidthClass,
  testId,
}: DialogProps) {
  const width = maxWidthClass?.includes("640") ? 640 : maxWidthClass?.includes("480") ? 480 : 540;

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={
        <div>
          <div className="t-16 font-semibold">{title}</div>
          {description ? (
            <div className="mt-1 t-12 font-normal text-[var(--text-secondary)]">{description}</div>
          ) : null}
        </div>
      }
      footer={footer ?? null}
      width={width}
      destroyOnHidden
      modalRender={(node) => <div data-testid={testId}>{node}</div>}
    >
      <div className="pt-2">{children}</div>
    </Modal>
  );
}
