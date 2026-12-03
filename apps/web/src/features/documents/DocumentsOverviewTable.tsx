import { getDocumentStatusSpec } from "@/lib/status-display";
import { FileTextOutlined, FolderOpenOutlined } from "@ant-design/icons";
import type { DocumentListItem } from "@cheeses/shared";
import { Button, Card, Empty, Table, Tag, Tooltip, Typography, theme } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { HTMLAttributes } from "react";

function parentDirOf(relativePath: string): string {
  const index = relativePath.lastIndexOf("/");
  return index > 0 ? relativePath.slice(0, index) : "";
}

export interface DocumentsOverviewTableProps {
  items: DocumentListItem[];
  selectedDirPath: string | null;
  driftedOnly: boolean;
  isLoading: boolean;
  onClearDirFilter: () => void;
  onSelectDocument: (documentId: string) => void;
  /** 表内目录列点击 → 反向选中树节点（双向同步）。 */
  onSelectDir: (dirPath: string | null) => void;
}

export function DocumentsOverviewTable({
  items,
  selectedDirPath,
  driftedOnly,
  isLoading,
  onClearDirFilter,
  onSelectDocument,
  onSelectDir,
}: DocumentsOverviewTableProps) {
  const { token } = theme.useToken();

  const columns: ColumnsType<DocumentListItem> = [
    {
      title: "文档名",
      dataIndex: "title",
      key: "title",
      width: "34%",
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
      title: "目录",
      dataIndex: "relative_path",
      key: "relative_path",
      width: "30%",
      ellipsis: { showTitle: false },
      render: (_value, doc) => {
        const dir = parentDirOf(doc.relative_path);
        if (!dir) {
          return (
            <Typography.Text type="secondary" className="block truncate">
              根目录
            </Typography.Text>
          );
        }
        return (
          <Tooltip title={`选中目录：${dir}`}>
            <Button
              type="link"
              size="small"
              icon={<FolderOpenOutlined aria-hidden="true" />}
              onClick={(event) => {
                event.stopPropagation();
                onSelectDir(dir);
              }}
              className="h-auto! max-w-full px-0!"
              style={{ color: token.colorTextSecondary }}
              data-testid="document-row-dir"
            >
              <span className="truncate">{dir}</span>
            </Button>
          </Tooltip>
        );
      },
    },
    {
      title: "状态",
      dataIndex: "status",
      key: "status",
      width: 112,
      render: (_value, doc) => {
        const spec = getDocumentStatusSpec(doc.status);
        return doc.status === "drifted" ? (
          <Tag color={spec.tagColor} data-testid="document-row-status">
            {spec.label}
          </Tag>
        ) : (
          <Typography.Text
            type="secondary"
            style={{ color: token.colorTextTertiary }}
            data-testid="document-row-status"
          >
            {spec.label}
          </Typography.Text>
        );
      },
    },
    {
      title: "关联概念",
      dataIndex: "concepts_count",
      key: "concepts_count",
      align: "right",
      width: 156,
      render: (_value, doc) => (
        <div className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap tabular-nums">
          <Typography.Text strong>{doc.concepts_count}</Typography.Text>
          {doc.pending_count > 0 ? <Tag color="warning">待确认 {doc.pending_count}</Tag> : null}
        </div>
      ),
    },
  ];

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-6" style={{ background: token.colorBgLayout }}>
      <div className="mx-auto max-w-[1040px] space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="space-y-0.5">
            <Typography.Title level={4}>
              {selectedDirPath ? `目录：${selectedDirPath}` : "活跃原始文档"}
            </Typography.Title>
            <Typography.Text type="secondary" className="block tabular-nums">
              共 {items.length} 篇文档
            </Typography.Text>
          </div>
          {selectedDirPath ? (
            <div className="flex items-center gap-2">
              <Tag closable onClose={onClearDirFilter} data-testid="dir-filter-tag">
                目录：{selectedDirPath}
              </Tag>
              <Button type="text" size="small" onClick={onClearDirFilter}>
                查看全部目录
              </Button>
            </div>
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
            scroll={{ x: 640 }}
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
        </Card>
      </div>
    </div>
  );
}
