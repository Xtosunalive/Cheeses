import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { DocumentStatusBadge } from "@/components/ui/StatusBadge";
import type { DocumentListItem } from "@cheeses/shared";
import { FileText } from "lucide-react";

export interface DocumentsOverviewTableProps {
  items: DocumentListItem[];
  selectedDirPath: string | null;
  driftedOnly: boolean;
  isLoading: boolean;
  onClearDirFilter: () => void;
  onSelectDocument: (documentId: string) => void;
}

export function DocumentsOverviewTable({
  items,
  selectedDirPath,
  driftedOnly,
  isLoading,
  onClearDirFilter,
  onSelectDocument,
}: DocumentsOverviewTableProps) {
  const filteredItems = selectedDirPath
    ? items.filter(
        (doc) =>
          doc.relative_path === selectedDirPath ||
          doc.relative_path.startsWith(`${selectedDirPath}/`),
      )
    : items;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[var(--surface-canvas)] p-6">
      <div className="mx-auto max-w-[920px] space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h1 className="t-16 font-semibold text-[var(--text-primary)]">
              {selectedDirPath ? `目录：${selectedDirPath}` : "活跃原始文档"}
            </h1>
            <p className="t-12 text-[var(--text-muted)] tabular-nums">
              共 {filteredItems.length} 篇文档（原始笔记原地只读纳管）
            </p>
          </div>
          {selectedDirPath ? (
            <Button variant="ghost" size="sm" onClick={onClearDirFilter}>
              查看全部目录
            </Button>
          ) : null}
        </div>

        {isLoading ? (
          <div className="py-12 text-center t-13 text-[var(--text-muted)]">正在加载文档列表...</div>
        ) : filteredItems.length === 0 ? (
          <div className="rounded-[10px] border-hairline bg-[var(--surface-elevated)] py-12 px-4 text-center t-13 text-[var(--text-secondary)]">
            {driftedOnly ? "当前没有原文有改动的文档" : "当前目录下暂无已登记文档"}
          </div>
        ) : (
          <div
            className="overflow-hidden rounded-[10px] border-hairline bg-[var(--surface-elevated)]"
            data-testid="documents-table"
          >
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b-hairline bg-[var(--surface-panel)] t-12 text-[var(--text-muted)]">
                  <th className="py-2.5 px-4 font-medium">文档名</th>
                  <th className="py-2.5 px-4 font-medium">相对路径</th>
                  <th className="py-2.5 px-4 font-medium">状态</th>
                  <th className="py-2.5 px-4 font-medium text-right">关联概念</th>
                </tr>
              </thead>
              <tbody className="divide-y-[0.5px] divide-[var(--border-hairline)]">
                {filteredItems.map((doc) => (
                  <tr
                    key={doc.id}
                    tabIndex={0}
                    onClick={() => onSelectDocument(doc.id)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onSelectDocument(doc.id);
                      }
                    }}
                    data-testid="document-row"
                    data-doc-path={doc.relative_path}
                    data-doc-status={doc.status}
                    className="hover:bg-[var(--surface-panel)] transition-colors duration-150 ease-out cursor-pointer"
                  >
                    <td className="py-3 px-4 t-13 font-medium text-[var(--text-primary)]">
                      <div className="flex items-center gap-2 min-w-0">
                        <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        <span className="truncate">{doc.title}</span>
                      </div>
                    </td>
                    <td className="py-3 px-4 t-12 font-mono text-[var(--text-secondary)]">
                      {doc.relative_path}
                    </td>
                    <td className="py-3 px-4">
                      <DocumentStatusBadge status={doc.status} testId="document-row-status" />
                    </td>
                    <td className="py-3 px-4 text-right t-12 tabular-nums">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <span className="text-[var(--text-primary)]">{doc.concepts_count}</span>
                        {doc.pending_count > 0 ? (
                          <Badge tone="amber">待确认 {doc.pending_count}</Badge>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
