import { Button } from "@/components/ui/Button";
import { AlertTriangle, BookPlus, FilePlus2, RefreshCw, RotateCcw } from "lucide-react";

export function LoadErrorState({
  message,
  onRetry,
  onRebuildIndex,
  isRebuilding,
}: {
  message: string;
  onRetry: () => void;
  onRebuildIndex: () => void;
  isRebuilding: boolean;
}) {
  return (
    <div
      className="flex h-full items-center justify-center p-6 bg-[var(--surface-canvas)]"
      data-testid="load-error-state"
    >
      <div
        className="w-full max-w-[520px] rounded-[10px] p-5 space-y-4"
        style={{
          backgroundColor: "var(--red-2)",
          borderWidth: "0.5px",
          borderStyle: "solid",
          borderColor: "var(--red-7)",
        }}
      >
        <div className="flex items-start gap-3">
          <span
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px]"
            style={{ backgroundColor: "var(--red-3)", color: "var(--red-11)" }}
          >
            <AlertTriangle className="h-4 w-4" />
          </span>
          <div className="space-y-1 min-w-0">
            <h2 className="t-16 font-semibold" style={{ color: "var(--red-11)" }}>
              知识库读取异常
            </h2>
            <p className="t-13 text-[var(--text-primary)] break-words">{message}</p>
            <p className="t-12 text-[var(--text-secondary)]">
              当前无法确认库内文档与概念状态，请先排查目录可读性或尝试重建索引。
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 pt-1">
          <Button variant="secondary" size="md" onClick={onRetry} data-testid="btn-retry-load">
            <RefreshCw className="h-3.5 w-3.5" />
            <span>重试</span>
          </Button>
          <Button
            variant="primary"
            size="md"
            onClick={onRebuildIndex}
            disabled={isRebuilding}
            data-testid="btn-error-rebuild"
          >
            <RotateCcw className={`h-3.5 w-3.5 ${isRebuilding ? "animate-spin" : ""}`} />
            <span>{isRebuilding ? "重建中..." : "重建索引"}</span>
          </Button>
        </div>
      </div>
    </div>
  );
}

export function EmptyLibraryState({
  onImportDocument,
  onCreateConcept,
}: {
  onImportDocument: () => void;
  onCreateConcept: () => void;
}) {
  return (
    <div
      className="flex h-full items-center justify-center p-6 bg-[var(--surface-canvas)]"
      data-testid="empty-library-state"
    >
      <div className="w-full max-w-[460px] rounded-[10px] border-hairline bg-[var(--surface-elevated)] p-6 text-center space-y-4">
        <div className="space-y-1.5">
          <h2 className="t-16 font-semibold text-[var(--text-primary)]">开始构建个人知识本体</h2>
          <p className="t-13 text-[var(--text-secondary)]">
            当前知识库还没有登记文档或概念。可以先导入库内已有笔记，或直接手动新建第一个概念。
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
          <Button
            variant="primary"
            size="md"
            onClick={onImportDocument}
            data-testid="empty-import-doc"
          >
            <FilePlus2 className="h-3.5 w-3.5" />
            <span>导入第一篇笔记</span>
          </Button>
          <Button
            variant="secondary"
            size="md"
            onClick={onCreateConcept}
            data-testid="empty-create-concept"
          >
            <BookPlus className="h-3.5 w-3.5" />
            <span>手动新建概念</span>
          </Button>
        </div>
      </div>
    </div>
  );
}
