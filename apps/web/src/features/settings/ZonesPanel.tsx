import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { DOMAIN_COLOR_HEX } from "@/lib/antd-theme";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { MoreOutlined, PlusOutlined } from "@ant-design/icons";
import { DEFAULT_DOMAIN_ID, type Domain, type ListDomainsResponse } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  Card,
  Dropdown,
  Empty,
  Popconfirm,
  Spin,
  Switch,
  Tooltip,
  Typography,
  theme,
} from "antd";
import { useState } from "react";
import { ZoneWizardModal } from "./ZoneWizardModal";

/**
 * 设置 → 知识域（ADR-049 / 契约 07 §1.2）：6 色圆角卡网格 + 一键「允许 AI / MCP 访问」
 * 授权开关 + 两步逻辑关联向导。默认域卡不可删（VAL-07），删除域 Popconfirm 明确提示
 * 关联概念将回挂默认知识域。卡顶 3px 水平 6 色条是全站唯一允许的彩色装饰条。
 */

const DOMAINS_STALE_TIME_MS = 30_000;

function ZoneCard({
  domain,
  toggling,
  deleting,
  onEdit,
  onToggleAccessible,
  onDelete,
}: {
  domain: Domain;
  toggling: boolean;
  deleting: boolean;
  onEdit: () => void;
  onToggleAccessible: (next: boolean) => void;
  onDelete: () => void;
}) {
  const { token } = theme.useToken();
  const [menuOpen, setMenuOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const isDefault = domain.id === DEFAULT_DOMAIN_ID;

  const colorHex = DOMAIN_COLOR_HEX[domain.color] ?? token.colorPrimary;

  const menuItems = [
    { key: "edit", label: "编辑" },
    ...(isDefault ? [] : [{ key: "delete", label: "删除" }]),
  ];

  return (
    <Card
      size="small"
      hoverable
      className="overflow-hidden"
      styles={{ body: { padding: 0 } }}
      data-testid="zone-card"
      data-zone-name={domain.name}
      data-zone-default={isDefault ? "true" : "false"}
      data-ai-accessible={domain.ai_accessible ? "true" : "false"}
    >
      {/* 全站唯一允许的彩色装饰条：卡顶 3px 水平知识域色条（契约 07 §三.1） */}
      <div aria-hidden="true" className="h-[3px] w-full" style={{ background: colorHex }} />
      <div className="space-y-2 p-3.5">
        <div className="flex items-start justify-between gap-2">
          <Typography.Text strong className="min-w-0 truncate" style={{ color: token.colorText }}>
            {domain.name}
          </Typography.Text>
          <Popconfirm
            title="确认删除该知识域？"
            description="删除后该域关联概念将回挂默认知识域，关联文档/目录与标签关联一并解除。"
            okText="删除"
            cancelText="取消"
            okButtonProps={{ danger: true, loading: deleting }}
            open={deleteConfirmOpen}
            onOpenChange={(next) => {
              if (!isDefault) setDeleteConfirmOpen(next);
            }}
            onConfirm={onDelete}
          >
            <Dropdown
              trigger={["click"]}
              open={menuOpen && !deleteConfirmOpen}
              onOpenChange={setMenuOpen}
              menu={{
                items: menuItems,
                onClick: ({ key }) => {
                  setMenuOpen(false);
                  if (key === "edit") onEdit();
                  if (key === "delete") setDeleteConfirmOpen(true);
                },
              }}
            >
              <Button
                type="text"
                size="small"
                icon={<MoreOutlined aria-hidden="true" />}
                aria-label={`${domain.name} 更多操作`}
                data-testid="zone-card-menu"
              />
            </Dropdown>
          </Popconfirm>
        </div>

        <Typography.Paragraph
          className="mb-0!"
          type="secondary"
          ellipsis={{ tooltip: domain.description || domain.name, rows: 2 }}
          data-testid="zone-card-description"
        >
          {isDefault
            ? `${domain.description ?? ""}（默认知识域，不可删除）`
            : domain.description || "暂无简介"}
        </Typography.Paragraph>

        <div className="flex items-center justify-between gap-2 pt-0.5">
          {domain.match_tags.length > 0 ? (
            <Typography.Text type="secondary" className="min-w-0 truncate text-xs">
              标签关联：{domain.match_tags.join("、")}
            </Typography.Text>
          ) : (
            <span />
          )}
          <Tooltip title="授权后该域命中的文档与概念才允许被云端 AI / 本机 MCP 读取（命中多个知识域时须全部授权方可访问）">
            <span className="flex shrink-0 items-center gap-1.5">
              <Typography.Text type="secondary" className="text-xs">
                允许 AI / MCP 访问
              </Typography.Text>
              <Switch
                size="small"
                checked={domain.ai_accessible}
                aria-label="允许 AI / MCP 访问"
                disabled={toggling}
                onChange={onToggleAccessible}
                data-testid={`zone-ai-switch-${domain.id}`}
              />
            </span>
          </Tooltip>
        </div>
      </div>
    </Card>
  );
}

export function ZonesPanel() {
  const queryClient = useQueryClient();
  const [wizardOpen, setWizardOpen] = useState(false);
  const [editingDomain, setEditingDomain] = useState<Domain | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const domainsQuery = useQuery({
    queryKey: queryKeys.domains,
    queryFn: apiClient.listDomains,
    staleTime: DOMAINS_STALE_TIME_MS,
  });

  // 知识域写入会同事务重算文档/概念逻辑域归属与 ai_accessible_all 投影，写后精准失效
  const refreshProjections = async () => {
    await queryClient.invalidateQueries({ queryKey: ["concepts"] });
    await queryClient.invalidateQueries({ queryKey: ["documents-tree"] });
    await queryClient.invalidateQueries({ queryKey: queryKeys.graph() });
    await queryClient.invalidateQueries({ queryKey: queryKeys.systemStatus });
  };

  const patchDomainCache = (domain: Domain) => {
    queryClient.setQueryData<ListDomainsResponse>(queryKeys.domains, (prev) =>
      prev
        ? {
            ontology_version: prev.ontology_version,
            domains: prev.domains.map((item) => (item.id === domain.id ? domain : item)),
          }
        : prev,
    );
  };

  const toggleMutation = useMutation({
    mutationFn: ({ id, aiAccessible }: { id: string; aiAccessible: boolean }) =>
      apiClient.updateDomain(id, { ai_accessible: aiAccessible }),
    onMutate: ({ id }) => setTogglingId(id),
    onSuccess: async (res) => {
      patchDomainCache(res.domain);
      await refreshProjections();
    },
    onError: () => {
      // 失败回滚：重取权威数据，UI 开关随缓存回弹（乐观态只存在于请求期）
      void queryClient.invalidateQueries({ queryKey: queryKeys.domains });
    },
    onSettled: () => setTogglingId(null),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiClient.deleteDomain(id),
    onMutate: (id) => setDeletingId(id),
    onSuccess: async (_res, id) => {
      queryClient.setQueryData<ListDomainsResponse>(queryKeys.domains, (prev) =>
        prev
          ? {
              ontology_version: prev.ontology_version,
              domains: prev.domains.filter((item) => item.id !== id),
            }
          : prev,
      );
      await refreshProjections();
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.domains });
    },
    onSettled: () => setDeletingId(null),
  });

  const domains = domainsQuery.data?.domains ?? [];

  const openCreate = () => {
    setEditingDomain(null);
    setWizardOpen(true);
  };

  const openEdit = (domain: Domain) => {
    setEditingDomain(domain);
    setWizardOpen(true);
  };

  return (
    <div className="space-y-3" data-testid="settings-zones-panel">
      <div className="flex items-center justify-between gap-2">
        <Typography.Text type="secondary">
          生长型逻辑知识域：按标签、概念归属与可选文档/目录多维关联（命中多个知识域时须全部授权方可访问）
        </Typography.Text>
        <Button
          type="primary"
          icon={<PlusOutlined aria-hidden="true" />}
          onClick={openCreate}
          data-testid="btn-create-zone"
        >
          新建知识域
        </Button>
      </div>

      {domainsQuery.isLoading ? (
        <div className="flex justify-center py-12">
          <Spin />
        </div>
      ) : domainsQuery.isError ? (
        <Card size="small">
          <QueryErrorState
            error={domainsQuery.error}
            onRetry={() => void domainsQuery.refetch()}
            compact
          />
        </Card>
      ) : domains.length === 0 ? (
        <Card size="small">
          <Empty description="暂无知识域" />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {domains.map((domain) => (
            <ZoneCard
              key={domain.id}
              domain={domain}
              toggling={togglingId === domain.id}
              deleting={deletingId === domain.id}
              onEdit={() => openEdit(domain)}
              onToggleAccessible={(next) =>
                toggleMutation.mutate({ id: domain.id, aiAccessible: next })
              }
              onDelete={() => deleteMutation.mutate(domain.id)}
            />
          ))}
        </div>
      )}

      <ZoneWizardModal
        open={wizardOpen}
        editing={editingDomain}
        onClose={() => {
          setWizardOpen(false);
          setEditingDomain(null);
        }}
        onSaved={async () => {
          setWizardOpen(false);
          setEditingDomain(null);
          await queryClient.invalidateQueries({ queryKey: queryKeys.domains });
          await refreshProjections();
        }}
      />
    </div>
  );
}
