import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { MoreOutlined, PlusOutlined } from "@ant-design/icons";
import type { PiiConfig, PiiMatchType, SecuritySettingsResponse } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  Card,
  Checkbox,
  Collapse,
  Dropdown,
  Input,
  Popconfirm,
  Radio,
  Space,
  Spin,
  Switch,
  Tag,
  Typography,
  theme,
} from "antd";
import { useState } from "react";
import { PiiItemFormModal } from "./PiiItemFormModal";

/**
 * 设置 → 隐私保护（ADR-056，对齐 auto-ontology 单卡父子结构）：
 * - 顶层统一卡片：主开关（开启时扫描自动附加只读 PII 标记并保护云端出域；关闭跳过后续检测，已有标记保留）
 *   + 云端发送方式单选（自动隐藏后还原 / 含隐私则跳过）；
 * - 卡片内默认收起折叠区：1) 保护内容清单（4 项内置勾选 + 自定义个人信息项 CRUD）2) 例外放行白名单。
 */

const SECURITY_STALE_TIME_MS = 30_000;

const BUILTIN_LABELS: Record<keyof PiiConfig["builtin_categories"], string> = {
  api_key: "密钥",
  cn_id_card: "身份证",
  cn_phone: "手机号",
  email: "邮箱",
};

const MATCH_TYPE_LABELS: Record<PiiMatchType, string> = {
  exact: "精确词",
  regex: "正则",
};

function patchSecurityAndRefresh(
  queryClient: ReturnType<typeof useQueryClient>,
  res: SecuritySettingsResponse,
): void {
  queryClient.setQueryData<SecuritySettingsResponse>(queryKeys.securitySettings, res);
  // PII 开启或规则变更会即时刷新文档/概念只读 PII 标记，写后精准失效相关读视图
  void queryClient.invalidateQueries({ queryKey: ["documents-tree"] });
  void queryClient.invalidateQueries({ queryKey: ["document-detail"] });
  void queryClient.invalidateQueries({ queryKey: ["concepts"] });
  void queryClient.invalidateQueries({ queryKey: ["concept-detail"] });
}

export function PrivacyPanel() {
  const queryClient = useQueryClient();
  const { token } = theme.useToken();
  const [itemModalOpen, setItemModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<PiiConfig["custom_items"][number] | null>(null);
  const [allowlistInput, setAllowlistInput] = useState("");
  const [deletingItemId, setDeletingItemId] = useState<string | null>(null);
  const [itemMenuFor, setItemMenuFor] = useState<string | null>(null);
  const [deleteConfirmFor, setDeleteConfirmFor] = useState<string | null>(null);

  const securityQuery = useQuery({
    queryKey: queryKeys.securitySettings,
    queryFn: apiClient.getSecuritySettings,
    staleTime: SECURITY_STALE_TIME_MS,
  });

  const piiMutation = useMutation({
    mutationFn: (payload: Parameters<typeof apiClient.updatePiiSettings>[0]) =>
      apiClient.updatePiiSettings(payload),
    onSuccess: (res) => patchSecurityAndRefresh(queryClient, res),
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "保存失败，请重试。");
    },
  });

  const deleteItemMutation = useMutation({
    mutationFn: (payload: Parameters<typeof apiClient.deletePiiItem>[0]) =>
      apiClient.deletePiiItem(payload),
    onSuccess: (res) => patchSecurityAndRefresh(queryClient, res),
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "删除失败，请重试。");
    },
    onSettled: () => setDeletingItemId(null),
  });

  const toggleItemMutation = useMutation({
    mutationFn: (payload: Parameters<typeof apiClient.updatePiiItem>[0]) =>
      apiClient.updatePiiItem(payload),
    onSuccess: (res) => patchSecurityAndRefresh(queryClient, res),
  });

  if (securityQuery.isLoading) {
    return (
      <div className="flex justify-center py-12">
        <Spin />
      </div>
    );
  }

  if (securityQuery.isError) {
    return (
      <Card size="small">
        <QueryErrorState
          error={securityQuery.error}
          onRetry={() => void securityQuery.refetch()}
          compact
        />
      </Card>
    );
  }

  const security = securityQuery.data;
  if (!security) return null;
  const pii = security.pii;

  const builtinKeys = Object.keys(pii.builtin_categories) as Array<
    keyof PiiConfig["builtin_categories"]
  >;
  const enabledBuiltinCount = builtinKeys.filter((key) => pii.builtin_categories[key]).length;
  const enabledCustomCount = pii.custom_items.filter((item) => item.enabled).length;

  const addAllowlist = () => {
    const value = allowlistInput.trim();
    if (!value) return;
    setAllowlistInput("");
    piiMutation.mutate({ allowlist_add: [value] });
  };

  return (
    <div className="space-y-4" data-testid="settings-privacy-panel">
      <Card
        size="small"
        title="个人信息保护（PII）"
        extra={
          <Switch
            checked={pii.enabled_for_cloud}
            aria-label="个人信息保护总开关"
            onChange={(next) => piiMutation.mutate({ enabled_for_cloud: next })}
            data-testid="pii-master-switch"
          />
        }
        data-testid="pii-master-card"
      >
        <div className="space-y-4">
          <Typography.Paragraph className="mb-0!" type="secondary">
            启用后，扫描导入会自动识别敏感信息并附加只读 PII 标签，同时保护云端 AI
            出域与搜索摘要；关闭则跳过后续检测，已有 PII 标签保留。
          </Typography.Paragraph>

          <div className="space-y-1.5">
            <Typography.Text strong>云端发送处理方式</Typography.Text>
            <div>
              <Radio.Group
                value={pii.mode}
                disabled={!pii.enabled_for_cloud}
                onChange={(event) => piiMutation.mutate({ mode: event.target.value })}
                aria-label="云端发送处理方式"
                data-testid="pii-mode-radio-group"
              >
                <Space direction="vertical" size={4}>
                  <Radio value="redact_and_restore" data-testid="pii-mode-radio-redact">
                    自动隐藏后还原（云端发占位符，返回后在内存还原）
                  </Radio>
                  <Radio value="skip_document" data-testid="pii-mode-radio-skip">
                    含隐私则跳过（不发送至云端）
                  </Radio>
                </Space>
              </Radio.Group>
            </div>
          </div>

          <Collapse
            size="small"
            defaultActiveKey={[]}
            data-testid="pii-advanced-collapse"
            items={[
              {
                key: "scope-and-allowlist",
                label: "保护内容清单与例外放行白名单",
                extra: (
                  <Typography.Text type="secondary" className="text-xs tabular-nums">
                    内置 {enabledBuiltinCount}/{builtinKeys.length}，自定义 {enabledCustomCount}
                    ，放行 {pii.allowlist.length}
                  </Typography.Text>
                ),
                children: (
                  <div className="space-y-4">
                    {/* 子区块 1：保护内容清单（内置 4 项 + 自定义个人项） */}
                    <div className="space-y-2.5" data-testid="pii-items-section">
                      <div className="flex items-center justify-between gap-2">
                        <Typography.Text strong>保护内容清单</Typography.Text>
                        <Button
                          size="small"
                          type="primary"
                          icon={<PlusOutlined aria-hidden="true" />}
                          onClick={() => {
                            setEditingItem(null);
                            setItemModalOpen(true);
                          }}
                          data-testid="btn-create-pii-item"
                        >
                          新建个人信息项
                        </Button>
                      </div>

                      <div
                        className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-[6px] px-3 py-2"
                        style={{ background: token.colorFillQuaternary }}
                      >
                        {builtinKeys.map((key) => (
                          <Checkbox
                            key={key}
                            checked={pii.builtin_categories[key]}
                            onChange={(e) =>
                              piiMutation.mutate({
                                builtin_categories: { [key]: e.target.checked },
                              })
                            }
                            data-testid={`pii-builtin-checkbox-${key}`}
                          >
                            {BUILTIN_LABELS[key]}
                          </Checkbox>
                        ))}
                      </div>

                      {pii.custom_items.length > 0 ? (
                        <div className="space-y-1.5">
                          {pii.custom_items.map((item) => (
                            <div
                              key={item.id}
                              className="flex items-center justify-between gap-2 rounded-[6px] px-3 py-2"
                              style={{ background: token.colorFillQuaternary }}
                              data-testid="pii-item-row"
                              data-item-name={item.name}
                              data-item-enabled={item.enabled ? "true" : "false"}
                            >
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <Space size={6}>
                                  <Tag style={{ marginInlineEnd: 0 }}>自定义</Tag>
                                  <Typography.Text className="min-w-0 truncate">
                                    {item.name}
                                  </Typography.Text>
                                </Space>
                                <Typography.Paragraph
                                  className="mb-0!"
                                  type="secondary"
                                  ellipsis={{
                                    tooltip: `${MATCH_TYPE_LABELS[item.match_type]}：${item.pattern} → ${item.placeholder}`,
                                  }}
                                >
                                  {MATCH_TYPE_LABELS[item.match_type]}｜{item.pattern} →{" "}
                                  {item.placeholder}
                                </Typography.Paragraph>
                              </div>
                              <Space size={4}>
                                <Switch
                                  size="small"
                                  checked={item.enabled}
                                  aria-label={`启用个人信息项：${item.name}`}
                                  onChange={(next) =>
                                    toggleItemMutation.mutate({ id: item.id, enabled: next })
                                  }
                                  data-testid={`pii-item-switch-${item.id}`}
                                />
                                <Popconfirm
                                  title="确认删除该个人信息项？"
                                  description="删除后扫描与云端出域将不再按此规则匹配。"
                                  okText="删除"
                                  cancelText="取消"
                                  okButtonProps={{
                                    danger: true,
                                    loading:
                                      deleteItemMutation.isPending && deletingItemId === item.id,
                                  }}
                                  open={deleteConfirmFor === item.id}
                                  onOpenChange={(next) =>
                                    setDeleteConfirmFor(next ? item.id : null)
                                  }
                                  onConfirm={() => {
                                    setDeletingItemId(item.id);
                                    deleteItemMutation.mutate({ id: item.id });
                                  }}
                                >
                                  <Dropdown
                                    trigger={["click"]}
                                    open={itemMenuFor === item.id && deleteConfirmFor !== item.id}
                                    onOpenChange={(next) => setItemMenuFor(next ? item.id : null)}
                                    menu={{
                                      items: [
                                        {
                                          key: "edit",
                                          label: "编辑",
                                          onClick: () => {
                                            setEditingItem(item);
                                            setItemModalOpen(true);
                                          },
                                        },
                                        { key: "delete", label: "删除" },
                                      ],
                                      onClick: ({ key }) => {
                                        setItemMenuFor(null);
                                        if (key === "delete") setDeleteConfirmFor(item.id);
                                      },
                                    }}
                                  >
                                    <Button
                                      type="text"
                                      size="small"
                                      icon={<MoreOutlined aria-hidden="true" />}
                                      aria-label={`${item.name} 更多操作`}
                                      data-testid="pii-item-menu"
                                    />
                                  </Dropdown>
                                </Popconfirm>
                              </Space>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>

                    {/* 子区块 2：例外放行白名单 */}
                    <div
                      className="space-y-2 pt-3"
                      style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
                      data-testid="pii-allowlist-section"
                    >
                      <Typography.Text strong>例外放行白名单</Typography.Text>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {pii.allowlist.length === 0 ? (
                          <Typography.Text type="secondary">暂无例外放行项</Typography.Text>
                        ) : (
                          pii.allowlist.map((entry) => (
                            <Tag
                              key={entry}
                              closable
                              onClose={(event) => {
                                event.preventDefault();
                                piiMutation.mutate({ allowlist_remove: [entry] });
                              }}
                              data-testid="pii-allowlist-chip"
                              data-entry={entry}
                            >
                              {entry}
                            </Tag>
                          ))
                        )}
                      </div>
                      <Space.Compact className="w-full max-w-[420px]">
                        <Input
                          value={allowlistInput}
                          onChange={(event) => setAllowlistInput(event.target.value)}
                          onPressEnter={addAllowlist}
                          placeholder="输入允许放行的内容，如：demo@example.com"
                          aria-label="例外放行白名单输入"
                          data-testid="pii-allowlist-input"
                        />
                        <Button
                          onClick={addAllowlist}
                          disabled={piiMutation.isPending}
                          data-testid="btn-add-allowlist"
                        >
                          添加
                        </Button>
                      </Space.Compact>
                    </div>
                  </div>
                ),
              },
            ]}
          />
        </div>
      </Card>

      <PiiItemFormModal
        open={itemModalOpen}
        editing={editingItem}
        onClose={() => {
          setItemModalOpen(false);
          setEditingItem(null);
        }}
        onSaved={(res) => {
          patchSecurityAndRefresh(queryClient, res);
          setItemModalOpen(false);
          setEditingItem(null);
        }}
      />
    </div>
  );
}
