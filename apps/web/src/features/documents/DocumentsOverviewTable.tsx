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
      width: "30%",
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
      width: "26%",
      ellipsis: { showTitle: false },
      render: (_value, doc) => {
        const dir = parentDirOf(doc.relative_path);
        if (!dir) {
          return (
            <span className="block truncate" style={{ color: token.colorTextQuaternary }}>
              根目录
            </span>
          );
        }
        return (
          <Tooltip title={`选中目录：${dir}`}>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                onSelectDir(dir);
              }}
              className="flex min-w-0 cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-left hover:underline"
              style={{ color: token.colorTextSecondary }}
              data-testid="document-row-dir"
            >
              <FolderOpenOutlined className="shrink-0" aria-hidden="true" />
              <span className="truncate">{dir}</span>
            </button>
          </Tooltip>
        );
      },
    },
    {
      title: "状态",
      dataIndex: "status",
      key: "status",
      width: 104,
      render: (_value, doc) => {
        const spec = getDocumentStatusSpec(doc.status);
        // 主次降噪：仅「原文有改动」保留彩色标签，已同步用普通辅助文字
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
      title: "黑名单",
      dataIndex: "excluded_by_blacklist",
      key: "excluded_by_blacklist",
      width: 92,
      render: (_value, doc) => {
        if (doc.mount_status === "unmounted") {
          return (
            <Tag style={{ color: token.colorTextTertiary }} data-testid="document-row-mount">
              未挂载
            </Tag>
          );
        }
        return doc.excluded_by_blacklist ? (
          <Tag style={{ color: token.colorTextTertiary }} data-testid="document-row-blacklist">
            已拉黑
          </Tag>
        ) : (
          <span style={{ color: token.colorTextQuaternary }}>—</span>
        );
      },
    },
    {
      title: "关联概念",
      dataIndex: "concepts_count",
      key: "concepts_count",
      align: "right",
      width: 150,
      render: (_value, doc) => (
        <div className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap tabular-nums">
          <span className="font-medium" style={{ color: token.colorText }}>
            {doc.concepts_count}
          </span>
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
            scroll={{ x: 720 }}
            loading={isLoading}
            pagination={false}
            columns={columns}
            dataSource={items}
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
