import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { SettingsPanel } from "@/lib/router";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Empty, Spin, theme } from "antd";
import { AiScopeCard } from "./AiScopeCard";
import { EvidenceOrganizeCard } from "./EvidenceOrganizeCard";

/**
 * 设置 → 语义编译（ADR-058 / v1.3 ADR-073 / v3.0 M22 方案 1B / v3.8 W1 切线 1）：
 * - 页顶警示条（不占卡）：发现模型未配置时引导直跳「模型」页；旧库授权配置保守迁移时
 *   引导核对「允许范围」并保存一次（`migrated_from_legacy`）；
 * - 纯配置卡序（一卡一类）：允许范围（本机回环隐藏）→ 自动整理新笔记（v3.7 W5）；
 * - v3.8 W1（ADR-123 / 活契约 07 §一）：移除已退役的同义词归并/候选关系开关与概念提炼/综述指令卡。
 */

const AI_STATUS_STALE_TIME_MS = 15_000;

export interface AiDiscoveryPanelProps {
  onNavigatePanel?: (panel: SettingsPanel) => void;
}

export function AiDiscoveryPanel({ onNavigatePanel }: AiDiscoveryPanelProps) {
  const { token } = theme.useToken();
  const aiStatusQuery = useQuery({
    queryKey: queryKeys.aiStatus,
    queryFn: apiClient.getAiStatus,
    staleTime: AI_STATUS_STALE_TIME_MS,
  });
  const policyQuery = useQuery({
    queryKey: queryKeys.accessPolicy,
    queryFn: apiClient.getAccessPolicy,
  });
  // v3.7 W5（UI-R13-01）：自动整理新笔记真实接线——库显示名与目录树供卡片展示。
  const librariesQuery = useQuery({
    queryKey: queryKeys.libraries,
    queryFn: () => apiClient.listLibraries(),
  });
  const treeQuery = useQuery({
    queryKey: queryKeys.documentsTree(),
    queryFn: () => apiClient.getDocumentsTree(),
  });
  const activeLibraryName =
    librariesQuery.data?.libraries.find(
      (library) => library.id === librariesQuery.data?.active_library_id,
    )?.display_name ?? "";

  if (aiStatusQuery.isLoading) {
    return (
      <div className="flex flex-col gap-4" data-testid="settings-ai-discovery-panel">
        <Card size="small" data-testid="ai-preferences-card">
          <div className="flex justify-center py-6">
            <Spin />
          </div>
        </Card>
      </div>
    );
  }

  if (aiStatusQuery.isError) {
    return (
      <div className="flex flex-col gap-4" data-testid="settings-ai-discovery-panel">
        <Card size="small" data-testid="ai-preferences-card">
          <QueryErrorState
            error={aiStatusQuery.error}
            onRetry={() => void aiStatusQuery.refetch()}
            compact
          />
        </Card>
      </div>
    );
  }

  const aiStatus = aiStatusQuery.data;
  if (!aiStatus) {
    return (
      <div className="flex flex-col gap-4" data-testid="settings-ai-discovery-panel">
        <Card size="small" data-testid="ai-preferences-card">
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无语义编译配置" />
        </Card>
      </div>
    );
  }

  const discoverySlot = aiStatus.models.find((slot) => slot.task === "discovery");
  const discoverySlotReady = discoverySlot?.enabled === true;
  const isLocalLoopback = aiStatus.discovery_egress === "local_loopback";

  // ADR-083：上游发现模型未配置时隐藏下游全部配置卡片
  if (!discoverySlotReady) {
    return (
      <div className="flex flex-col gap-4" data-testid="settings-ai-discovery-panel">
        <Alert
          type="warning"
          showIcon
          title="自动整理模型未配置，请先在「模型」页填写。"
          action={
            onNavigatePanel ? (
              <Button
                type="link"
                size="small"
                onClick={() => onNavigatePanel("models")}
                data-testid="link-goto-models"
              >
                去配置模型
              </Button>
            ) : undefined
          }
          data-testid="ai-discovery-slot-disabled-hint"
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4" data-testid="settings-ai-discovery-panel">
      {!isLocalLoopback && policyQuery.data?.migrated_from_legacy ? (
        <Alert
          type="info"
          showIcon
          closable
          title="检测到旧版授权配置已保守迁移，请核对下方「允许范围」并保存一次。"
          data-testid="ai-scope-migrated-hint"
        />
      ) : null}

      {!isLocalLoopback ? <AiScopeCard /> : null}

      <Card size="small" title="策略开关" data-testid="ai-preferences-card">
        <div className="flex flex-col gap-3">
          {/*
            v3.7 W5（UI-R13-01）：两种已配置模型共用一处的「自动整理新笔记」——
            靠近允许范围（云端在 AiScopeCard 之下；本机独立选本库目录，绝不写云端范围）。
          */}
          <EvidenceOrganizeCard
            destination={isLocalLoopback ? "local_loopback" : "cloud_api"}
            directoryTree={treeQuery.data?.tree ?? []}
            libraryName={activeLibraryName}
          />
        </div>
      </Card>
    </div>
  );
}
