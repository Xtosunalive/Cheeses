import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { DocumentStatusBadge } from "@/components/ui/StatusBadge";
import { FileTextOutlined } from "@ant-design/icons";
import type { DocumentListItem } from "@cheeses/shared";
import { Card, Empty, Table, Tooltip } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { HTMLAttributes } from "react";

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

  const columns: ColumnsType<DocumentListItem> = [
    {
      title: "文档名",
      dataIndex: "title",
      key: "title",
      width: "32%",
      ellipsis: { showTitle: false },
      render: (_value, doc) => (
        <Tooltip title={doc.title}>
          <div className="flex items-center gap-2 min-w-0 font-medium text-[var(--text-primary)]">
            <FileTextOutlined className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
            <span className="truncate">{doc.title}</span>
          </div>
        </Tooltip>
      ),
    },
    {
      title: "相对路径",
      dataIndex: "relative_path",
      key: "relative_path",
      width: "36%",
      ellipsis: { showTitle: false },
      render: (value: string) => (
        <Tooltip title={value}>
          <span className="block truncate t-12 font-mono text-[var(--text-secondary)]">
            {value}
          </span>
        </Tooltip>
      ),
    },
    {
      title: "状态",
      dataIndex: "status",
      key: "status",
      width: 112,
      render: (_value, doc) => (
        <DocumentStatusBadge status={doc.status} testId="document-row-status" />
      ),
    },
    {
      title: "关联概念",
      dataIndex: "concepts_count",
      key: "concepts_count",
      align: "right",
      width: 164,
      render: (_value, doc) => (
        <div className="inline-flex items-center justify-end gap-1.5 t-12 tabular-nums whitespace-nowrap">
          <span className="text-[var(--text-primary)] font-medium">{doc.concepts_count}</span>
          {doc.pending_count > 0 ? <Badge tone="amber">待确认 {doc.pending_count}</Badge> : null}
        </div>
      ),
    },
  ];

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[var(--surface-canvas)] p-6">
      <div className="mx-auto max-w-[1040px] space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h1 className="t-16 font-semibold text-[var(--text-primary)] m-0">
              {selectedDirPath ? `目录：${selectedDirPath}` : "活跃原始文档"}
            </h1>
            <p className="t-12 text-[var(--text-muted)] tabular-nums m-0">
              共 {filteredItems.length} 篇文档
            </p>
          </div>
          {selectedDirPath ? (
            <Button variant="ghost" size="sm" onClick={onClearDirFilter}>
              查看全部目录
            </Button>
          ) : null}
        </div>

        <Card
          className="overflow-hidden"
          styles={{ body: { padding: 0 } }}
          data-testid="documents-table"
        >
          <Table<DocumentListItem>
            rowKey="id"
            size="middle"
            tableLayout="fixed"
            scroll={{ x: 680 }}
            loading={isLoading}
            pagination={false}
            columns={columns}
            dataSource={filteredItems}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    driftedOnly ? "当前没有原文有改动的文档" : "当前目录下暂无已登记文档"
                  }
                />
              ),
            }}
            onRow={(doc) =>
              ({
                tabIndex: 0,
                onClick: () => onSelectDocument(doc.id),
                onKeyDown: (event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onSelectDocument(doc.id);
                  }
                },
                "data-testid": "document-row",
                "data-doc-path": doc.relative_path,
                "data-doc-status": doc.status,
                className: "cursor-pointer",
              }) as HTMLAttributes<HTMLTableRowElement> & Record<string, unknown>
            }
          />
        </Card>
      </div>
    </div>
  );
}
