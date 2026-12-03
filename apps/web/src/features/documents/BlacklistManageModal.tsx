import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { PlusOutlined } from "@ant-design/icons";
import type { IgnorePathEntry } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Empty, Form, Input, Modal, Select, Table, Tooltip, theme } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useState } from "react";

const DEFAULT_SOURCE_ROOT = "default";

function formatAddedAt(iso: string | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 目录黑名单管理弹窗（剧本 8 ② / M5）：查看与维护 `ontology.yaml#ignore_paths`，
 * 拉黑目录及其 .md 不入池、不产 pending；移出黑名单自动重扫恢复漂移不吞。
 */
export function BlacklistManageModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<{ path_prefix: string }>();
  const [removingKey, setRemovingKey] = useState<string | null>(null);

  const settingsQuery = useQuery({
    queryKey: queryKeys.settings,
    queryFn: apiClient.getSettings,
    enabled: open,
  });

  const addMutation = useMutation({
    mutationKey: ["settings", "ignore-paths", "add"],
    mutationFn: apiClient.addIgnorePath,
    onSuccess: async () => {
      form.resetFields();
      toast.success("目录已加入黑名单");
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "加入黑名单失败，请重试。");
    },
  });

  const removeMutation = useMutation({
    mutationKey: ["settings", "ignore-paths", "remove"],
    mutationFn: apiClient.removeIgnorePath,
    onMutate: (input) => {
      setRemovingKey(`${input.source_root ?? DEFAULT_SOURCE_ROOT}::${input.path_prefix}`);
    },
    onSuccess: async (res) => {
      if (res.restored_docs_count && res.restored_docs_count > 0) {
        toast.success(`已移出黑名单，恢复 ${res.restored_docs_count} 篇文档`);
      } else {
        toast.success("已移出黑名单");
      }
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "移出黑名单失败，请重试。");
    },
    onSettled: () => {
      setRemovingKey(null);
    },
  });

  const handleSubmit = (values: { path_prefix?: string }) => {
    const prefix = values.path_prefix?.trim();
    if (!prefix) return;
    addMutation.mutate({ source_root: DEFAULT_SOURCE_ROOT, path_prefix: prefix });
  };

  const columns: ColumnsType<IgnorePathEntry> = [
    {
      title: "文档源",
      dataIndex: "source_root",
      key: "source_root",
      width: 84,
      render: (value: string) => (
        <span style={{ color: token.colorTextSecondary }}>
          {value === DEFAULT_SOURCE_ROOT ? "主库" : value}
        </span>
      ),
    },
    {
      title: "目录前缀",
      dataIndex: "path_prefix",
      key: "path_prefix",
      ellipsis: { showTitle: false },
      render: (value: string) => (
        <Tooltip title={value}>
          <span className="font-mono" style={{ color: token.colorText }}>
            {value}
          </span>
        </Tooltip>
      ),
    },
    {
      title: "加入时间",
      dataIndex: "added_at",
      key: "added_at",
      width: 150,
      render: (value: string | undefined) => (
        <span className="tabular-nums" style={{ color: token.colorTextTertiary }}>
          {formatAddedAt(value)}
        </span>
      ),
    },
    {
      title: "操作",
      key: "actions",
      width: 80,
      align: "right",
      render: (_value, entry) => {
        const entryKey = `${entry.source_root}::${entry.path_prefix}`;
        return (
          <Button
            type="link"
            size="small"
            danger
            loading={removingKey === entryKey}
            onClick={() =>
              removeMutation.mutate({
                source_root: entry.source_root,
                path_prefix: entry.path_prefix,
              })
            }
            data-testid={`blacklist-remove-${entry.path_prefix}`}
          >
            移出
          </Button>
        );
      },
    },
  ];

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title="目录黑名单管理"
      width={560}
      footer={
        <Button onClick={onClose} data-testid="blacklist-close">
          关闭
        </Button>
      }
      destroyOnHidden
      modalRender={(node) => <div data-testid="blacklist-modal">{node}</div>}
    >
      <div className="space-y-4 pt-2">
        <Form
          form={form}
          layout="vertical"
          onFinish={(values) => handleSubmit(values as { path_prefix?: string })}
        >
          <div className="flex items-end gap-2">
            <Form.Item
              name="path_prefix"
              className="mb-0 min-w-0 flex-1"
              rules={[{ required: true, message: "请输入目录前缀，例如 archive/" }]}
            >
              <Input
                placeholder="目录前缀，如 archive/ 或 archive/旧笔记.md"
                allowClear
                data-testid="blacklist-input"
              />
            </Form.Item>
            <Form.Item name="source_root" initialValue={DEFAULT_SOURCE_ROOT} className="mb-0">
              <Select
                disabled
                options={[{ value: DEFAULT_SOURCE_ROOT, label: "主库" }]}
                className="w-[104px]"
                data-testid="blacklist-source-root"
              />
            </Form.Item>
            <Button
              type="primary"
              icon={<PlusOutlined aria-hidden="true" />}
              loading={addMutation.isPending}
              onClick={() => form.submit()}
              data-testid="blacklist-add"
            >
              加入黑名单
            </Button>
          </div>
        </Form>

        <p className="m-0" style={{ color: token.colorTextTertiary }}>
          被拉黑目录及其 .md 不入库、不产待确认概念，也不删除既有概念；移出黑名单后自动重扫恢复。
        </p>

        <div data-testid="blacklist-table">
          <Table<IgnorePathEntry>
            rowKey={(entry) => `${entry.source_root}::${entry.path_prefix}`}
            size="small"
            tableLayout="fixed"
            loading={settingsQuery.isLoading}
            pagination={false}
            columns={columns}
            dataSource={settingsQuery.data?.ignore_paths ?? []}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="暂无黑名单目录。可将不再入库的归档目录前缀加入黑名单。"
                />
              ),
            }}
          />
        </div>
      </div>
    </Modal>
  );
}
