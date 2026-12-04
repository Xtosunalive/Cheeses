import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { toastDiscoveryResult } from "@/lib/ai-discovery";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { SettingsPanel } from "@/lib/router";
import { toast } from "@/lib/toast";
import type { AiStatusResponse, UpdateAiPreferencesRequest } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Empty, Spin, Switch, Typography, theme } from "antd";
import { AiPromptConfigCard } from "./AiPromptConfigCard";

/**
 * 设置 → 语义编译（ADR-058，对齐 auto-ontology SemanticCompilation + 成熟 Agent 提示词心智）：
 * 1. 编译状态卡：上次编译时间、按增量水位统计的待扫描已授权笔记数与「立即扫描」按钮；
 * 2. 编译策略卡：每项开关附直白效果与查看位置说明（同义词归并建议 / 候选关系抽取）；
 * 3. 自定义系统提示词卡（AiPromptConfigCard）：概念提炼与概念综述两块，配示例与只读内置规则。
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
      <div className="space-y-4" data-testid="settings-ai-discovery-panel">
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
      <div className="space-y-4" data-testid="settings-ai-discovery-panel">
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
      <div className="space-y-4" data-testid="settings-ai-discovery-panel">
        <Card size="small" data-testid="ai-status-card">
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无语义编译状态" />
        </Card>
      </div>
    );
  }

  const discoverySlot = aiStatus.models.find((slot) => slot.task === "discovery");
  const discoverySlotReady = discoverySlot?.enabled === true;
  const lastRun = aiStatus.last_run;
  const authorizedCount = aiStatus.authorized_docs_count;
  const pendingDelta = aiStatus.pending_delta_docs_count;

  return (
    <div className="space-y-4" data-testid="settings-ai-discovery-panel">
      <Typography.Text type="secondary" className="block">
        按需扫描已授权知识域的笔记，自动提炼待确认概念与关系（绝不自动修改原笔记；概念综述在各概念详情页按需起草）。
      </Typography.Text>

      <Card size="small" data-testid="ai-status-card" title="编译状态">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <Typography.Text strong className="block">
                {lastRun ? lastRunHeadline(lastRun.status) : "尚未运行过语义编译"}
              </Typography.Text>
              <Typography.Text type="secondary" className="block" data-testid="ai-status-last-run">
                {lastRun
                  ? `上次编译时间：${formatTime(lastRun.started_at)}（${lastRunStatusText(lastRun.status)}）`
                  : "尚未运行（不会在后台自动偷跑，点击右侧按需启动）"}
              </Typography.Text>
            </div>
            <Button
              type={pendingDelta > 0 ? "primary" : "default"}
              size="small"
              onClick={() => discoveryMutation.mutate()}
              loading={discoveryMutation.isPending}
              disabled={!discoverySlotReady}
              data-testid="btn-run-incremental-discovery"
            >
              立即扫描
            </Button>
          </div>

          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] px-3 py-2"
            style={{ background: token.colorFillQuaternary }}
          >
            <div className="space-y-0.5">
              <span data-testid="ai-status-pending-delta" className="tabular-nums">
                待扫描已授权笔记：{pendingDelta} 篇
              </span>
              <Typography.Text type="secondary" className="block">
                {authorizedCount === 0
                  ? "当前还没有已授权给 AI 的笔记，请先为知识域开启「允许 AI / MCP 访问」"
                  : pendingDelta === 0
                    ? `共 ${authorizedCount ?? 0} 篇已授权笔记，内容均已是最新，无需重复扫描`
                    : "仅扫描新增或改动过的已授权笔记，提炼结果进入「概念库 → 待确认」供你审核"}
              </Typography.Text>
            </div>
            {authorizedCount === 0 && onNavigatePanel ? (
              <Button
                type="link"
                size="small"
                className="px-0!"
                onClick={() => onNavigatePanel("zones")}
                data-testid="link-goto-zones"
              >
                去配置知识域
              </Button>
            ) : null}
          </div>

          {!discoverySlotReady ? (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] px-3 py-2"
              style={{
                background: token.colorWarningBg,
                border: `1px solid ${token.colorWarningBorder}`,
              }}
              data-testid="ai-discovery-slot-disabled-hint"
            >
              <Typography.Text type="secondary">
                发现模型未配置，请先前往「模型」页填写接口地址与密钥后即可运行。
              </Typography.Text>
              {onNavigatePanel ? (
                <Button
                  type="link"
                  size="small"
                  className="px-0!"
                  onClick={() => onNavigatePanel("models")}
                  data-testid="link-goto-models"
                >
                  去配置模型
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </Card>

      <Card size="small" data-testid="ai-preferences-card" title="编译策略">
        <div className="flex flex-col gap-3">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-0.5">
              <Typography.Text strong className="block">
                同义词归并建议
              </Typography.Text>
              <Typography.Text type="secondary" className="block">
                自动识别不同笔记中同一概念的近义写法（如 JWT 与 JSON Web Token），在「概念库 →
                待确认」顶部折叠提示合并；关闭则各自独立列出。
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
                扫描时一并识别概念间的显式关联，仅挂在对应「概念详情页」待确认，确认落盘前绝不进入图谱；关闭则只提炼概念。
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

      <AiPromptConfigCard
        preferences={aiStatus.ai_preferences}
        builtinPrompts={aiStatus.builtin_prompts}
      />
    </div>
  );
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function lastRunHeadline(status: string): string {
  switch (status) {
    case "running":
      return "语义编译运行中";
    case "completed":
      return "语义编译已完成";
    case "failed":
      return "上次语义编译未完成";
    case "skipped_pii":
      return "上次扫描因隐私保护策略跳过";
    default:
      return "语义编译状态";
  }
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
