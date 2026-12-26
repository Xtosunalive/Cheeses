import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import {
  DEFAULT_DOMAIN_ID,
  type GetAccessPolicyResponse,
  type McpConnectionInfoResponse,
} from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Checkbox, Spin, Typography, theme } from "antd";
import { useState } from "react";

export interface McpScopeCardProps {
  info: McpConnectionInfoResponse;
}

/**
 * 设置 → MCP →「开放范围」卡（v1.3 ADR-073 / 契约 07 §三.6 §三.9）：
 * 以 `Checkbox` 多选清单（对齐 ADR-065：多选清单禁用 Switch）原地勾选对 MCP 开放的
 * 非默认自定义知识域（写 `access_policy.mcp_exposure.allowed_domain_ids`），勾选即刻
 * PATCH 保存并联动刷新「开放已确认概念 N 个」实时统计；尚无自定义知识域时空态引导
 * 「前往知识域新建」。
 */
export function McpScopeCard({ info }: McpScopeCardProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();

  const domainsQuery = useQuery({
    queryKey: queryKeys.domains,
    queryFn: apiClient.listDomains,
    staleTime: 30_000,
  });
  const policyQuery = useQuery({
    queryKey: queryKeys.accessPolicy,
    queryFn: apiClient.getAccessPolicy,
  });

  const [savingDomainId, setSavingDomainId] = useState<string | null>(null);

  const customDomains = (domainsQuery.data?.domains ?? []).filter(
    (domain) => domain.id !== DEFAULT_DOMAIN_ID,
  );
  const allowedDomainIds = policyQuery.data?.access_policy.mcp_exposure.allowed_domain_ids ?? [];
  const allowedSet = new Set(allowedDomainIds);

  const patchMutation = useMutation({
    mutationKey: ["mcp-access-policy-mutation"],
    mutationFn: (nextDomainIds: string[]) =>
      apiClient.updateAccessPolicy({ mcp_exposure: { allowed_domain_ids: nextDomainIds } }),
    onMutate: (nextDomainIds) => {
      // 勾选即刻生效的乐观口径：先写策略缓存，再等 PATCH 与连接信息刷新
      queryClient.setQueryData<GetAccessPolicyResponse>(queryKeys.accessPolicy, (prev) =>
        prev
          ? {
              ...prev,
              access_policy: {
                ...prev.access_policy,
                mcp_exposure: { allowed_domain_ids: nextDomainIds },
              },
            }
          : prev,
      );
    },
    onSuccess: async (res) => {
      queryClient.setQueryData<GetAccessPolicyResponse>(queryKeys.accessPolicy, (prev) =>
        // 保存成功即已写盘固化：同步更新 ontology_version 与旧库迁移标记，触发下游检索测试清旧态
        prev
          ? {
              ...prev,
              access_policy: res.access_policy,
              ontology_version: res.ontology_version,
              migrated_from_legacy: false,
            }
          : prev,
      );
      // 开放已确认概念计数由服务端重算：刷新连接信息（含 authorized_*_count）
      await queryClient.invalidateQueries({ queryKey: queryKeys.mcpConnectionInfo });
    },
    onError: async (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "更新开放范围失败，请重试。");
      await queryClient.invalidateQueries({ queryKey: queryKeys.accessPolicy });
    },
    onSettled: () => setSavingDomainId(null),
  });

  const handleToggle = (domainId: string, checked: boolean) => {
    const next = checked
      ? [...allowedSet, domainId]
      : allowedDomainIds.filter((id) => id !== domainId);
    setSavingDomainId(domainId);
    patchMutation.mutate(next);
  };

  return (
    <Card size="small" title="开放范围" data-testid="mcp-scope-card">
      {domainsQuery.isLoading || policyQuery.isLoading ? (
        <div className="flex justify-center py-6">
          <Spin />
        </div>
      ) : domainsQuery.isError ? (
        <QueryErrorState
          error={domainsQuery.error}
          onRetry={() => void domainsQuery.refetch()}
          compact
        />
      ) : policyQuery.isError ? (
        <QueryErrorState
          error={policyQuery.error}
          onRetry={() => void policyQuery.refetch()}
          compact
        />
      ) : customDomains.length === 0 ? (
        <div className="space-y-2" data-testid="mcp-empty-scope">
          <Typography.Text type="secondary" className="block">
            尚无自定义知识域，MCP 暴露范围仅限非默认自定义知识域。
          </Typography.Text>
          <Button type="link" size="small" className="px-0!" href="#/glossary">
            前往知识域新建
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-col items-start gap-2" data-testid="mcp-domain-checklist">
            {customDomains.map((domain) => (
              <Checkbox
                key={domain.id}
                checked={allowedSet.has(domain.id)}
                disabled={patchMutation.isPending && savingDomainId !== domain.id}
                onChange={(e) => handleToggle(domain.id, e.target.checked)}
                data-testid={`mcp-domain-checkbox-${domain.id}`}
              >
                {domain.name}
              </Checkbox>
            ))}
          </div>

          {/* ADR-066：计数与全站一致的 Typography 层级；勾选后经连接信息刷新实时更新 */}
          <div className="space-y-2" data-testid="mcp-overview-stats">
            <div className="flex items-center justify-between gap-4">
              <Typography.Text type="secondary">开放知识域</Typography.Text>
              <Typography.Text className="tabular-nums" data-testid="mcp-domains-count">
                {info.authorized_domains_count} 个
              </Typography.Text>
            </div>
            <div
              className="flex items-center justify-between gap-4 pt-2"
              style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
            >
              <Typography.Text type="secondary">开放已确认概念</Typography.Text>
              <Typography.Text className="tabular-nums" data-testid="mcp-concepts-count">
                {info.authorized_concepts_count} 个
              </Typography.Text>
            </div>
            <Typography.Text
              type="secondary"
              className="block micro"
              data-testid="mcp-scope-rule-hint"
            >
              MCP
              按知识域自动派生开放概念，不支持单独配置概念；仅统计显式归属已勾选知识域的已确认概念（不含默认知识域或仅靠标签匹配的概念）。
            </Typography.Text>
            {info.authorized_domains_count > 0 && info.authorized_concepts_count === 0 ? (
              <Typography.Text
                type="warning"
                className="block micro"
                data-testid="mcp-scope-zero-concepts-hint"
              >
                当前已开放知识域下暂无显式归属的已确认概念，可在概念详情页修改「所属知识域」后自动纳入开放。
              </Typography.Text>
            ) : null}
          </div>
        </div>
      )}
    </Card>
  );
}
