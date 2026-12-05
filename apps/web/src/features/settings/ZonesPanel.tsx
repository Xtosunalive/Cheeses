import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { DOMAIN_COLOR_HEX } from "@/lib/antd-theme";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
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
import { Ellipsis, Plus } from "lucide-react";
import { useState } from "react";
import { CreateZoneModal } from "./CreateZoneModal";

/**
 * 设置 → 知识域总览（ADR-049 / ADR-056）：
 * - 点击知识域卡片直达 `#/settings/zones/:id` 详情页（Switch 与 ⋮ 菜单点击阻止冒泡）；
 * - 「新建知识域」为纯图标按钮（Plus，aria-label 同名，ADR-063），弹轻量单步窗，
 *   创建成功后直达新知识域详情页；
 * - 默认域不可删除，删除自定义域通过 Popconfirm 二次确认并提示概念回挂默认域。
 */

const DOMAINS_STALE_TIME_MS = 30_000;

export interface ZonesPanelProps {
  onOpenZone: (zoneId: string) => void;
}

function ZoneCard({
  domain,
  toggling,
  deleting,
  onOpen,
  onToggleAccessible,
  onDelete,
}: {
  domain: Domain;
  toggling: boolean;
  deleting: boolean;
  onOpen: () => void;
  onToggleAccessible: (next: boolean) => void;
  onDelete: () => void;
}) {
  const { token } = theme.useToken();
  const [menuOpen, setMenuOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const isDefault = domain.id === DEFAULT_DOMAIN_ID;

  const colorHex = DOMAIN_COLOR_HEX[domain.color] ?? token.colorPrimary;

  const menuItems = [
    { key: "edit", label: "进入配置" },
    ...(isDefault ? [] : [{ key: "delete", label: "删除" }]),
  ];

  return (
    <Card
      size="small"
      hoverable
      className="cursor-pointer overflow-hidden"
      styles={{ body: { padding: 0 } }}
      onClick={onOpen}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
      data-testid="zone-card"
      data-zone-id={domain.id}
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
          <span
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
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
                  onClick: ({ key, domEvent }) => {
                    domEvent.stopPropagation();
                    setMenuOpen(false);
                    if (key === "edit") onOpen();
                    if (key === "delete") setDeleteConfirmOpen(true);
                  },
                }}
              >
                <Button
                  type="text"
                  size="small"
                  icon={<Ellipsis />}
                  aria-label={`${domain.name} 更多操作`}
                  data-testid="zone-card-menu"
                />
              </Dropdown>
            </Popconfirm>
          </span>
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
              标签：{domain.match_tags.join("、")}
            </Typography.Text>
          ) : (
            <span />
          )}
          <Tooltip title="授权后该域命中的文档与概念才允许被云端 AI / 本机 MCP 读取（命中多个知识域时须全部授权方可访问）">
            <span
              className="flex shrink-0 items-center gap-1.5"
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
            >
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

export function ZonesPanel({ onOpenZone }: ZonesPanelProps) {
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const domainsQuery = useQuery({
    queryKey: queryKeys.domains,
    queryFn: apiClient.listDomains,
    staleTime: DOMAINS_STALE_TIME_MS,
  });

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

  return (
    <div className="flex flex-col gap-3" data-testid="settings-zones-panel">
      <div className="flex items-center justify-end gap-2">
        <Tooltip title="新建知识域" trigger={["hover", "focus"]}>
          <Button
            type="primary"
            aria-label="新建知识域"
            icon={<Plus />}
            onClick={() => setCreateOpen(true)}
            data-testid="btn-create-zone"
          />
        </Tooltip>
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
              onOpen={() => onOpenZone(domain.id)}
              onToggleAccessible={(next) =>
                toggleMutation.mutate({ id: domain.id, aiAccessible: next })
              }
              onDelete={() => deleteMutation.mutate(domain.id)}
            />
          ))}
        </div>
      )}

      <CreateZoneModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={async (domain) => {
          setCreateOpen(false);
          await queryClient.invalidateQueries({ queryKey: queryKeys.domains });
          await refreshProjections();
          onOpenZone(domain.id);
        }}
      />
    </div>
  );
}
