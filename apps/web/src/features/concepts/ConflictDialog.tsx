import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { AlertTriangle } from "lucide-react";

export interface ConflictDialogProps {
  open: boolean;
  conceptName: string;
  onReloadDisk: () => void;
  onCancel: () => void;
  isReloading: boolean;
}

export function ConflictDialog({
  open,
  conceptName,
  onReloadDisk,
  onCancel,
  isReloading,
}: ConflictDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      title="检测到外部修改冲突"
      maxWidthClass="max-w-[460px]"
      testId="conflict-409-dialog"
      footer={
        <>
          <Button
            variant="secondary"
            size="md"
            onClick={onCancel}
            disabled={isReloading}
            data-testid="btn-conflict-cancel"
          >
            取消
          </Button>
          <Button
            variant="dangerSolid"
            size="md"
            onClick={onReloadDisk}
            disabled={isReloading}
            data-testid="btn-conflict-reload"
          >
            {isReloading ? "重新加载中..." : "重新加载磁盘最新"}
          </Button>
        </>
      }
    >
      <div className="flex items-start gap-3">
        <span
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px]"
          style={{ backgroundColor: "var(--red-3)", color: "var(--red-11)" }}
        >
          <AlertTriangle className="h-4 w-4" />
        </span>
        <div className="space-y-2 t-13 text-[var(--text-primary)]">
          <p>
            概念「<span className="font-medium">{conceptName}</span>
            」在本地文件已被外部修改，为防止覆盖你的手动更改，本次保存已被拦截。
          </p>
          <p className="t-12 text-[var(--text-secondary)]">
            选择「重新加载磁盘最新」将放弃本次网页修改并同步磁盘最新内容；选择「取消」可保留当前表单内容以便对照。
          </p>
        </div>
      </div>
    </Dialog>
  );
}
