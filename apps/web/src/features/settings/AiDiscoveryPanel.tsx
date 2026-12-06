import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { toastDiscoveryResult } from "@/lib/ai-discovery";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { SettingsPanel } from "@/lib/router";
import { toast } from "@/lib/toast";
import type { AiStatusResponse, UpdateAiPreferencesRequest } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Empty, Spin, Switch, Typography, theme } from "antd";
import { AiPromptCard } from "./AiPromptCard";
import { AiScopeCard } from "./AiScopeCard";

/**
 * 设置 → 语义编译（ADR-058 / v1.3 ADR-073，卡序见 ADR-064 + 契约 07 §三.6）：
 * 页顶警示条（不占卡）：发现模型未配置时引导直跳「模型」页；旧库授权配置保守迁移时
 * 引导核对「允许范围」并保存一次（`migrated_from_legacy`）；
 * 卡序（一卡一类，ADR-064）：编译状态 → 允许范围（v1.3 新增）→ 策略开关 → 概念提炼指令 → 概念综述指令。
 */

const AI_STATUS_STALE_TIME_MS = 15_000;

export interface AiDiscoveryPanelProps {
  onNavigatePanel?: (panel: SettingsPanel) => void;
}

export function AiDiscoveryPanel({ onNavigatePanel }: AiDiscoveryPanelProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const aiStatusQuery = useQuery({
    queryKey: queryKeys.aiStatus,
    queryFn: apiClient.getAiStatus,
    staleTime: AI_STATUS_STALE_TIME_MS,
  });
  const policyQuery = useQuery({
    queryKey: queryKeys.accessPolicy,
    queryFn: apiClient.getAccessPolicy,
  });

  const discoveryMutation = useMutation({
    mutationFn: () => apiClient.runAiDiscovery({ scope: "incremental_authorized" }),
    onSuccess: async (result) => {
      toastDiscoveryResult(result);
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "语义编译运行失败，请重试。");
    },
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
        <Card size="small" data-testid="ai-status-card">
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
        <Card size="small" data-testid="ai-status-card">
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
        <Card size="small" data-testid="ai-status-card">
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无语义编译状态" />
        </Card>
      </div>
    );
  }

  const discoverySlot = aiStatus.models.find((slot) => slot.task === "discovery");
  const discoverySlotReady = discoverySlot?.enabled === true;
  const isLocalLoopback = aiStatus.discovery_egress === "local_loopback";
  const lastRun = aiStatus.last_run;
  const authorizedCount = aiStatus.authorized_docs_count;
  const pendingDelta = aiStatus.pending_delta_docs_count;
  const piiSkippedCount = aiStatus.pii_skipped_docs_count ?? 0;

  // ADR-083（对齐 auto-ontology SemanticCompilationForm）：上游发现模型未配置时隐藏下游全部卡片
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

  return (
    <div className="flex flex-col gap-4" data-testid="settings-ai-discovery-panel">
      {/* 页顶信息条（可关闭，不占卡）：云端旧库授权配置保守迁移后引导核对并保存一次（AC-R13-02） */}
      {!isLocalLoopback && policyQuery.data?.migrated_from_legacy ? (
        <Alert
          type="info"
          showIcon
          closable
          title="检测到旧版授权配置已保守迁移，请核对下方「允许范围」并保存一次。"
          data-testid="ai-scope-migrated-hint"
        />
      ) : null}

      {/* 上游 → 下游依赖序（ADR-083）：本机回环模型免云端白名单，结构性隐藏允许范围树 */}
      {!isLocalLoopback ? <AiScopeCard /> : null}

      <Card size="small" title="策略开关" data-testid="ai-preferences-card">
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
              loading={prefsMutation.isPending}
              aria-label="候选关系抽取"
              onChange={(next) => prefsMutation.mutate({ enable_relation_candidates: next })}
              data-testid="pref-switch-relations"
            />
          </div>
        </div>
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

      <Card size="small" title="编译状态" data-testid="ai-status-card">
        <div className="space-y-3">
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] px-3 py-2.5"
            style={{ border: `1px solid ${token.colorBorderSecondary}` }}
          >
            <div className="space-y-0.5">
              <Typography.Text strong className="block">
                上次编译
              </Typography.Text>
              <Typography.Text type="secondary" className="block" data-testid="ai-status-last-run">
                {lastRun
                  ? `${formatTime(lastRun.started_at)} · ${lastRunStatusText(lastRun.status)}`
                  : "尚未运行"}
              </Typography.Text>
            </div>
            <Button
              type={pendingDelta > 0 ? "primary" : "default"}
              size="small"
              onClick={() => discoveryMutation.mutate()}
              loading={discoveryMutation.isPending}
              data-testid="btn-run-incremental-discovery"
            >
              立即扫描
            </Button>
          </div>

          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] px-3 py-2.5"
            style={{ border: `1px solid ${token.colorBorderSecondary}` }}
          >
            <div className="space-y-0.5 pr-3">
              <span data-testid="ai-status-pending-delta" className="font-medium tabular-nums">
                待扫描：{pendingDelta} 篇
              </span>
              <Typography.Text type="secondary" className="block">
                {authorizedCount === 0
                  ? isLocalLoopback
                    ? "暂无可扫描的非黑名单笔记"
                    : "尚无允许云端加工的笔记，可在上方「允许范围」卡勾选目录或文档"
                  : pendingDelta === 0
                    ? `覆盖 ${authorizedCount ?? 0} 篇均为最新`
                    : "仅扫描新增或改动的笔记，结果进入待确认"}
              </Typography.Text>
              {piiSkippedCount > 0 ? (
                <Typography.Text
                  type="secondary"
                  className="block tabular-nums"
                  data-testid="ai-status-pii-skipped"
                >
                  隐私跳过：{piiSkippedCount} 篇
                </Typography.Text>
              ) : null}
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function lastRunStatusText(status: string): string {
  switch (status) {
    case "running":
      return "进行中";
    case "completed":
      return "已完成";
    case "failed":
      return "失败";
    case "blocked_auth":
      return "密钥未配置";
    case "skipped_pii":
      return "含敏感文档已跳过";
    default:
      return status;
  }
}
