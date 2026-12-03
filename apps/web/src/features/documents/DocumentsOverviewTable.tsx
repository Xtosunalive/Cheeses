import { getDocumentStatusSpec } from "@/lib/status-display";
import { FileTextOutlined } from "@ant-design/icons";
import type { DocumentListItem } from "@cheeses/shared";
import { Button, Card, Empty, Table, Tag, Tooltip, theme } from "antd";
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
  const { token } = theme.useToken();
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
          <div
            className="flex min-w-0 items-center gap-2 font-medium"
            style={{ color: token.colorText }}
          >
            <FileTextOutlined
              className="shrink-0"
              style={{ color: token.colorTextTertiary }}
              aria-hidden="true"
            />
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
          <span className="t-12 block truncate" style={{ color: token.colorTextSecondary }}>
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
      render: (_value, doc) => {
        const spec = getDocumentStatusSpec(doc.status);
        // 主次降噪：仅「原文有改动」保留彩色标签，已同步用普通辅助文字
        return doc.status === "drifted" ? (
          <Tag
            color={spec.tagColor}
            style={{ marginInlineEnd: 0 }}
            data-testid="document-row-status"
          >
            {spec.label}
          </Tag>
        ) : (
          <span
            className="t-12"
            style={{ color: token.colorTextSecondary }}
            data-testid="document-row-status"
          >
            {spec.label}
          </span>
        );
      },
    },
    {
      title: "关联概念",
      dataIndex: "concepts_count",
      key: "concepts_count",
      align: "right",
      width: 164,
      render: (_value, doc) => (
        <div className="t-12 inline-flex items-center justify-end gap-1.5 whitespace-nowrap tabular-nums">
          <span className="font-medium" style={{ color: token.colorText }}>
            {doc.concepts_count}
          </span>
          {doc.pending_count > 0 ? (
            <Tag color="warning" style={{ marginInlineEnd: 0 }}>
              待确认 {doc.pending_count}
            </Tag>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-6" style={{ background: token.colorBgLayout }}>
      <div className="mx-auto max-w-[1040px] space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h1 className="t-18 m-0 font-semibold" style={{ color: token.colorText }}>
              {selectedDirPath ? `目录：${selectedDirPath}` : "活跃原始文档"}
            </h1>
            <p className="t-12 m-0 tabular-nums" style={{ color: token.colorTextTertiary }}>
              共 {filteredItems.length} 篇文档
            </p>
          </div>
          {selectedDirPath ? (
            <Button type="text" size="small" onClick={onClearDirFilter}>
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
