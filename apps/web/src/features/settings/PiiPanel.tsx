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
 * 设置 → 敏感信息保护（PII）（契约 07 §1.2 / ADR-051）：
 * 卡 1 总开关 + 双处置模式；卡 2 四项内置开关 + 个人项 CRUD（名称/匹配类型/匹配内容/
 * 占位符/开关，非法正则后端 422 就近呈现）；卡 3 误报白名单 chips。全部仅写本机
 * `.cheeses/local-security.json`（0600 不入 Git），零阻塞大弹窗。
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

function patchSecurityCache(
  queryClient: ReturnType<typeof useQueryClient>,
  res: SecuritySettingsResponse,
): void {
  queryClient.setQueryData<SecuritySettingsResponse>(queryKeys.securitySettings, res);
}

export function PiiPanel() {
  const queryClient = useQueryClient();
  const { token } = theme.useToken();
  const [itemModalOpen, setItemModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<PiiConfig["custom_items"][number] | null>(null);
  const [allowlistInput, setAllowlistInput] = useState("");

  const securityQuery = useQuery({
    queryKey: queryKeys.securitySettings,
    queryFn: apiClient.getSecuritySettings,
    staleTime: SECURITY_STALE_TIME_MS,
  });

  const piiMutation = useMutation({
    mutationFn: (payload: Parameters<typeof apiClient.updatePiiSettings>[0]) =>
      apiClient.updatePiiSettings(payload),
    onSuccess: (res) => patchSecurityCache(queryClient, res),
    onError: (err) => {
      // 白名单重复等校验错误轻提示，无阻塞大弹窗
      toast.error(err instanceof Error ? err.message : "保存失败，请重试。");
    },
  });

  const itemMutation = useMutation({
    mutationFn: (payload: Parameters<typeof apiClient.deletePiiItem>[0]) =>
      apiClient.deletePiiItem(payload),
    onSuccess: (res) => patchSecurityCache(queryClient, res),
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "删除失败，请重试。");
    },
    onSettled: () => setDeletingItemId(null),
  });

  const [deletingItemId, setDeletingItemId] = useState<string | null>(null);
  const [itemMenuFor, setItemMenuFor] = useState<string | null>(null);
  const [deleteConfirmFor, setDeleteConfirmFor] = useState<string | null>(null);

  // 单条开关复用 PATCH items 通道
  const toggleItemMutation = useMutation({
    mutationFn: (payload: Parameters<typeof apiClient.updatePiiItem>[0]) =>
      apiClient.updatePiiItem(payload),
    onSuccess: (res) => patchSecurityCache(queryClient, res),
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

  const addAllowlist = () => {
    const value = allowlistInput.trim();
    if (!value) return;
    setAllowlistInput("");
    piiMutation.mutate({ allowlist_add: [value] });
  };

  return (
    <div className="space-y-4" data-testid="settings-pii-panel">
      {/* 卡 1：云端出域 PII 保护总开关 + 双处置模式 */}
      <Card
        size="small"
        title="云端出域 PII 保护"
        extra={
          <Switch
            checked={pii.enabled_for_cloud}
            aria-label="云端出域 PII 保护总开关"
            onChange={(next) => piiMutation.mutate({ enabled_for_cloud: next })}
            data-testid="pii-master-switch"
          />
        }
        data-testid="pii-master-card"
      >
        <Typography.Paragraph className="mb-2!" type="secondary">
          本机回环模型不受拦截；命中云端处置策略：
        </Typography.Paragraph>
        <Radio.Group
          value={pii.mode}
          disabled={!pii.enabled_for_cloud}
          onChange={(event) => piiMutation.mutate({ mode: event.target.value })}
          aria-label="云端处置策略"
          data-testid="pii-mode-radio-group"
        >
          <Space direction="vertical" size={4}>
            <Radio value="redact_and_restore" data-testid="pii-mode-radio-redact">
              自动内存可逆脱敏并继续
            </Radio>
            <Radio value="skip_document" data-testid="pii-mode-radio-skip">
              自动跳过含敏感项文档
            </Radio>
          </Space>
        </Radio.Group>
      </Card>

      {/* 卡 2：内置四项 + 个人项清单 */}
      <Card
        size="small"
        title="个人信息保护项清单"
        extra={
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
        }
        data-testid="pii-items-card"
      >
        <div className="space-y-2">
          {(
            Object.keys(pii.builtin_categories) as Array<keyof PiiConfig["builtin_categories"]>
          ).map((key) => (
            <div
              key={key}
              className="flex items-center justify-between gap-2 rounded-[6px] px-3 py-2"
              style={{ background: token.colorFillQuaternary }}
              data-testid={`pii-builtin-row-${key}`}
            >
              <Space size={6}>
                <Tag color="default" style={{ marginInlineEnd: 0 }}>
                  内置
                </Tag>
                <Typography.Text>{BUILTIN_LABELS[key]}</Typography.Text>
              </Space>
              <Switch
                size="small"
                checked={pii.builtin_categories[key]}
                aria-label={`内置敏感项：${BUILTIN_LABELS[key]}`}
                onChange={(next) => piiMutation.mutate({ builtin_categories: { [key]: next } })}
                data-testid={`pii-builtin-switch-${key}`}
              />
            </div>
          ))}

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
                  <Tag style={{ marginInlineEnd: 0 }}>个人</Tag>
                  <Typography.Text className="min-w-0 truncate">{item.name}</Typography.Text>
                </Space>
                <Typography.Paragraph
                  className="mb-0!"
                  type="secondary"
                  ellipsis={{
                    tooltip: `${MATCH_TYPE_LABELS[item.match_type]}：${item.pattern} → ${item.placeholder}`,
                  }}
                >
                  {MATCH_TYPE_LABELS[item.match_type]}｜{item.pattern} → {item.placeholder}
                </Typography.Paragraph>
              </div>
              <Space size={4}>
                <Switch
                  size="small"
                  checked={item.enabled}
                  aria-label={`启用个人信息项：${item.name}`}
                  onChange={(next) => toggleItemMutation.mutate({ id: item.id, enabled: next })}
                  data-testid={`pii-item-switch-${item.id}`}
                />
                <Popconfirm
                  title="确认删除该个人信息项？"
                  description="删除后云端出域将不再按此规则脱敏或跳过。"
                  okText="删除"
                  cancelText="取消"
                  okButtonProps={{
                    danger: true,
                    loading: itemMutation.isPending && deletingItemId === item.id,
                  }}
                  open={deleteConfirmFor === item.id}
                  onOpenChange={(next) => setDeleteConfirmFor(next ? item.id : null)}
                  onConfirm={() => {
                    setDeletingItemId(item.id);
                    itemMutation.mutate({ id: item.id });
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
      </Card>

      {/* 卡 3：误报白名单 */}
      <Card size="small" title="误报白名单（仅存本机不入 Git）" data-testid="pii-allowlist-card">
        <div className="flex flex-wrap items-center gap-1.5 pb-1">
          {pii.allowlist.length === 0 ? (
            <Typography.Text type="secondary">暂无白名单条目</Typography.Text>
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
        <Space.Compact className="pt-1">
          <Input
            value={allowlistInput}
            onChange={(event) => setAllowlistInput(event.target.value)}
            onPressEnter={addAllowlist}
            placeholder="输入误报示例，如：demo@example.com"
            aria-label="误报白名单输入"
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
      </Card>

      <PiiItemFormModal
        open={itemModalOpen}
        editing={editingItem}
        onClose={() => {
          setItemModalOpen(false);
          setEditingItem(null);
        }}
        onSaved={(res) => {
          patchSecurityCache(queryClient, res);
          setItemModalOpen(false);
          setEditingItem(null);
        }}
      />
    </div>
  );
}
