import { apiClient } from "@/lib/api-client";
import { toast } from "@/lib/toast";
import type { PiiConfig, PiiMatchType } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  Card,
  Dropdown,
  Popconfirm,
  Space,
  Switch,
  Tag,
  Tooltip,
  Typography,
  theme,
} from "antd";
import { Ellipsis, Plus } from "lucide-react";
import { useState } from "react";
import { PiiItemFormModal } from "./PiiItemFormModal";
import { patchSecurityAndRefresh } from "./pii-security-cache";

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

export interface PiiItemsCardProps {
  pii: PiiConfig;
}

/**
 * 设置 → 隐私保护 →「保护内容清单」卡（ADR-064 一卡一类，不再折叠）：
 * 内置 4 项保护类型勾选 + 自定义个人信息项（启停 / 编辑 / 删除，删除走 Popconfirm 明写后果）；
 * 卡右上角「新建个人信息项」为纯图标按钮（Plus，aria-label 同名，ADR-063），
 * 打开结构化 CRUD 弹窗（ADR-051）。
 */
export function PiiItemsCard({ pii }: PiiItemsCardProps) {
  const queryClient = useQueryClient();
  const { token } = theme.useToken();
  const [itemModalOpen, setItemModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<PiiConfig["custom_items"][number] | null>(null);
  const [deletingItemId, setDeletingItemId] = useState<string | null>(null);
  const [itemMenuFor, setItemMenuFor] = useState<string | null>(null);
  const [deleteConfirmFor, setDeleteConfirmFor] = useState<string | null>(null);

  const toggleBuiltinMutation = useMutation({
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

  const builtinKeys = Object.keys(pii.builtin_categories) as Array<
    keyof PiiConfig["builtin_categories"]
  >;

  return (
    <>
      <Card
        size="small"
        title="保护内容清单"
        data-testid="pii-items-card"
        extra={
          <Tooltip title="新建个人信息项" trigger={["hover", "focus"]}>
            <Button
              size="small"
              type="primary"
              aria-label="新建个人信息项"
              icon={<Plus />}
              onClick={() => {
                setEditingItem(null);
                setItemModalOpen(true);
              }}
              data-testid="btn-create-pii-item"
            />
          </Tooltip>
        }
      >
        <div className="space-y-2.5" data-testid="pii-items-section">
          <div
            className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-[6px] px-3 py-2"
            style={{ background: token.colorFillQuaternary }}
          >
            {builtinKeys.map((key) => (
              <span key={key} className="inline-flex items-center gap-1.5">
                {/* ADR-065：启用语义统一用开关（行内小号），不用勾选 */}
                <Switch
                  size="small"
                  checked={pii.builtin_categories[key]}
                  aria-label={`启用内置保护项：${BUILTIN_LABELS[key]}`}
                  onChange={(next) =>
                    toggleBuiltinMutation.mutate({
                      builtin_categories: { [key]: next },
                    })
                  }
                  data-testid={`pii-builtin-switch-${key}`}
                />
                <Typography.Text>{BUILTIN_LABELS[key]}</Typography.Text>
              </span>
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
                      description="删除后扫描与云端出域将不再按此规则匹配。"
                      okText="删除"
                      cancelText="取消"
                      okButtonProps={{
                        danger: true,
                        loading: deleteItemMutation.isPending && deletingItemId === item.id,
                      }}
                      open={deleteConfirmFor === item.id}
                      onOpenChange={(next) => setDeleteConfirmFor(next ? item.id : null)}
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
                          icon={<Ellipsis />}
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
    </>
  );
}
