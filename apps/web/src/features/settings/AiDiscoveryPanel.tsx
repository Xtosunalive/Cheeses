import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { ApiClientError, apiClient, getExpectedLibraryId } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { SettingsPanel } from "@/lib/router";
import { toast } from "@/lib/toast";
import type { AiStatusResponse, UpdateAiPreferencesRequest } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Empty, Spin, Switch, Typography, theme } from "antd";
import { AiPromptCard } from "./AiPromptCard";
import { AiScopeCard } from "./AiScopeCard";
import { AiSettingsPreview, readSettingsPreview } from "./AiSettingsPreview";

/**
 * 设置 → 语义编译（ADR-058 / v1.3 ADR-073 / v3.0 M22 方案 1B 回归纯配置页）：
 * - 页顶警示条（不占卡）：发现模型未配置时引导直跳「模型」页；旧库授权配置保守迁移时
 *   引导核对「允许范围」并保存一次（`migrated_from_legacy`）；
 * - 纯配置卡序（一卡一类，ADR-064 / ADR-083）：允许范围（本机回环隐藏）→ 策略开关 →
 *   概念提炼指令 → 概念综述指令；
 * - 批量与单篇「AI 发现」运行入口统一收口「数据源」，本页不再常驻编译状态控制卡。
 */

const AI_STATUS_STALE_TIME_MS = 15_000;

export interface AiDiscoveryPanelProps {
  onNavigatePanel?: (panel: SettingsPanel) => void;
}

function useAiSettingsPreview() {
  const fixture = readSettingsPreview();
  const libraries = useQuery({
    queryKey: queryKeys.libraries,
    queryFn: () => apiClient.listLibraries(),
    enabled: Boolean(fixture),
  });
  const preview =
    fixture &&
    libraries.data?.active_library_id === fixture.libraryId &&
    getExpectedLibraryId() === fixture.libraryId &&
    libraries.data.libraries.some(
      (lib) =>
        lib.id === fixture.libraryId && lib.root_path === `/chez37-isolated/${fixture.libraryId}`,
    )
      ? fixture
      : null;
  return { preview, previewPending: Boolean(fixture && libraries.isPending) };
}

export function AiDiscoveryPanel({ onNavigatePanel }: AiDiscoveryPanelProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const { preview, previewPending } = useAiSettingsPreview();
  const aiStatusQuery = useQuery({
    queryKey: queryKeys.aiStatus,
    queryFn: apiClient.getAiStatus,
    staleTime: AI_STATUS_STALE_TIME_MS,
  });
  const policyQuery = useQuery({
    queryKey: queryKeys.accessPolicy,
    queryFn: apiClient.getAccessPolicy,
    enabled: !preview && !previewPending,
  });

  const prefsMutation = useMutation({
    mutationFn: (patch: UpdateAiPreferencesRequest) => apiClient.updateAiPreferences(patch),
    onMutate: async (patch) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.aiStatus });
      queryClient.setQueryData<AiStatusResponse>(queryKeys.aiStatus, (prev) =>
        prev ? { ...prev, ai_preferences: { ...prev.ai_preferences, ...patch } } : prev,
      );
    },
    onSuccess: (res) => {
      toast.success("已保存");
      queryClient.setQueryData<AiStatusResponse>(queryKeys.aiStatus, (prev) =>
        prev ? { ...prev, ai_preferences: res.ai_preferences } : prev,
      );
    },
    onError: async (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "保存失败，请重试。");
      await queryClient.invalidateQueries({ queryKey: queryKeys.aiStatus });
    },
  });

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
          title="发现模型未配置，请先在「模型」页填写。"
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

  if (previewPending) return <Spin />;
  const policyRows = (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-0.5">
          <Typography.Text strong className="block">
            同义词归并建议
          </Typography.Text>
          <Typography.Text type="secondary" className="block">
            识别不同笔记中的近义写法（如 JWT 与 JSON Web Token），在待确认页签顶部提示合并。
          </Typography.Text>
        </div>
        <Switch
          checked={aiStatus.ai_preferences.enable_synonym_clustering}
          disabled={Boolean(preview)}
          loading={prefsMutation.isPending}
          aria-label="同义词归并建议"
          onChange={(next) => prefsMutation.mutate({ enable_synonym_clustering: next })}
          data-testid="pref-switch-synonym"
        />
      </div>

      <div
        className="flex items-start justify-between gap-4 pt-3"
        style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
      >
        <div className="space-y-0.5">
          <Typography.Text strong className="block">
            候选关系抽取
          </Typography.Text>
          <Typography.Text type="secondary" className="block">
            扫描时一并识别概念间关联，挂在概念详情页待确认，确认落盘后才进入图谱。
          </Typography.Text>
        </div>
        <Switch
          checked={aiStatus.ai_preferences.enable_relation_candidates}
          disabled={Boolean(preview)}
          loading={prefsMutation.isPending}
          aria-label="候选关系抽取"
          onChange={(next) => prefsMutation.mutate({ enable_relation_candidates: next })}
          data-testid="pref-switch-relations"
        />
      </div>
    </div>
  );

  if (preview) {
    return (
      <AiSettingsPreview key={preview.libraryId} scenario={preview.scenario}>
        {policyRows}
      </AiSettingsPreview>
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
        {policyRows}
      </Card>

      <AiPromptCard
        kind="discovery"
        preferences={aiStatus.ai_preferences}
        builtinPrompt={aiStatus.builtin_prompts?.discovery}
      />
      <AiPromptCard
        kind="wiki"
        preferences={aiStatus.ai_preferences}
        builtinPrompt={aiStatus.builtin_prompts?.wiki}
      />
    </div>
  );
}
