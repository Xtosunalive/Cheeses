import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { DocumentStatusBadge } from "@/components/shell/StatusBadge";
import { displayFileName } from "@/lib/file-name";
import type { DocumentListItem } from "@cheeses/shared";
import { Empty, Table, Tag, Tooltip, Typography, theme } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { HTMLAttributes } from "react";

export interface DocumentsOverviewTableProps {
  items: DocumentListItem[];
  selectedDirPath: string | null;
  driftedOnly: boolean;
  isLoading: boolean;
  onSelectDocument: (documentId: string) => void;
}

/**
 * 活跃原始文档汇总表（ADR-045）：
 * 左侧已常驻 300px 文档目录树，本表不再重复显示「目录」列，仅聚焦文档名、状态与关联概念。
 * 目录筛选的显示与清除分别唯一收口：标题「目录：<path>」与目录树「全部文档」按钮。
 * v1.4 视觉基线（契约 07 §三.10）：主区无框列表——表格不再包圆角白卡，定宽 960px 居中。
 */
export function DocumentsOverviewTable({
  items,
  selectedDirPath,
  driftedOnly,
  isLoading,
  onSelectDocument,
}: DocumentsOverviewTableProps) {
  const { token } = theme.useToken();

  const columns: ColumnsType<DocumentListItem> = [
    {
      title: "文档名",
      dataIndex: "title",
      key: "title",
      ellipsis: { showTitle: false },
      render: (_value, doc) => (
        <Tooltip title={displayFileName(doc.title)}>
          <div
            className="flex min-w-0 items-center gap-2 font-medium"
            style={{ color: token.colorText }}
          >
            <span className="truncate">{displayFileName(doc.title)}</span>
            {doc.pii_tagged ? (
              <Tooltip
                title={doc.pii_hit_summary ? `含敏感信息：${doc.pii_hit_summary}` : "含敏感信息"}
              >
                <Tag
                  color="warning"
                  className="shrink-0"
                  style={{ marginInlineEnd: 0 }}
                  data-testid="document-row-pii-tag"
                >
                  PII
                </Tag>
              </Tooltip>
            ) : null}
          </div>
        </Tooltip>
      ),
    },
    {
      title: "状态",
      dataIndex: "status",
      key: "status",
      width: 120,
      // W-10: reuse the detail page DocumentStatusBadge so synced/drifted share one Tag form.
      render: (_value, doc) => (
        <DocumentStatusBadge status={doc.status} testId="document-row-status" />
      ),
    },
    {
      title: "关联概念",
      dataIndex: "concepts_count",
      key: "concepts_count",
      align: "right",
      width: 168,
      render: (_value, doc) => (
        <div className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap tabular-nums">
          <Typography.Text strong>{doc.concepts_count}</Typography.Text>
          {doc.pending_count > 0 ? <Tag color="warning">待确认 {doc.pending_count}</Tag> : null}
        </div>
      ),
    },
  ];

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto p-6"
      style={{ background: token.colorBgContainer }}
    >
      <div className="mx-auto flex max-w-[960px] flex-col gap-4">
        <SemanticPageTitle title="文档库" />
        {/* 目录上下文唯一表达 = 下方标题；清除筛选唯一出口 = 目录树「全部文档」按钮 */}
        <div className="space-y-0.5">
          <Typography.Title level={4}>
            {selectedDirPath ? `目录：${selectedDirPath}` : "活跃原始文档"}
          </Typography.Title>
          <Typography.Text type="secondary" className="block tabular-nums">
            共 {items.length} 篇文档
          </Typography.Text>
        </div>

        {/* 无框列表：测试锚点 documents-table 保持不变（组件测试与 e2e 依赖） */}
        <div data-testid="documents-table">
          <Table<DocumentListItem>
            rowKey="id"
            size="middle"
            tableLayout="fixed"
            scroll={{ x: 520 }}
            loading={isLoading}
            pagination={false}
            columns={columns}
            dataSource={items}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={driftedOnly ? "当前没有原文有改动的文档" : "当前目录下暂无活跃文档"}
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
        </div>
      </div>
    </div>
  );
}
