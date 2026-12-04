import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { toastDiscoveryResult } from "@/lib/ai-discovery";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { useDirtySessionRegistration } from "@/lib/unsaved-guard";
import type { AiStatusResponse, UpdateAiPreferencesRequest } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Empty, Input, Spin, Switch, Typography, theme } from "antd";
import { useEffect, useRef, useState } from "react";

/**
 * 设置 → AI 发现与编译（M9，ADR-056 单职责独立子页）：
 * 三张卡（发现状态 / 策略开关 / 自定义提示词前缀）；
 * 此页零模型密钥信息（密钥归「模型」页），页名由导航 + 面包屑承担（ADR-056/057 极简纪律）。
 */

const AI_STATUS_STALE_TIME_MS = 15_000;

interface PromptPrefixDraft {
  discovery: string;
  wiki: string;
}

export function AiDiscoveryPanel() {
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
      toast.error(err instanceof Error ? err.message : "增量发现失败，请重试。");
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

  const preferences = aiStatusQuery.data?.ai_preferences ?? null;
  const [prefixBaseline, setPrefixBaseline] = useState<PromptPrefixDraft>({
    discovery: "",
    wiki: "",
  });
  const [prefixDraft, setPrefixDraft] = useState<PromptPrefixDraft>({ discovery: "", wiki: "" });
  const prefixLoadedRef = useRef(false);

  useEffect(() => {
    if (!preferences || prefixLoadedRef.current) return;
    prefixLoadedRef.current = true;
    const baseline = {
      discovery: preferences.discovery_prompt_prefix,
      wiki: preferences.wiki_prompt_prefix,
    };
    setPrefixBaseline(baseline);
    setPrefixDraft(baseline);
  }, [preferences]);

  const prefixDirty =
    prefixDraft.discovery !== prefixBaseline.discovery || prefixDraft.wiki !== prefixBaseline.wiki;

  // AC-R7-07：提示词草稿为脏时注册全局守卫会话（离开页面前弹确认，防丢稿）。
  useDirtySessionRegistration(
    "ai-discovery-prompt-prefix",
    prefixDirty,
    "AI 发现与编译的未保存提示词修改",
  );

  const savePrefixMutation = useMutation({
    mutationFn: (draft: PromptPrefixDraft) =>
      apiClient.updateAiPreferences({
        discovery_prompt_prefix: draft.discovery,
        wiki_prompt_prefix: draft.wiki,
      }),
    onSuccess: (res, draft) => {
      toast.success("已保存");
      setPrefixBaseline({ discovery: draft.discovery, wiki: draft.wiki });
      queryClient.setQueryData<AiStatusResponse>(queryKeys.aiStatus, (prev) =>
        prev ? { ...prev, ai_preferences: res.ai_preferences } : prev,
      );
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "保存失败，请重试。");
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
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无 AI 引擎状态" />
        </Card>
      </div>
    );
  }

  const discoverySlot = aiStatus.models.find((slot) => slot.task === "discovery");
  const discoverySlotReady = discoverySlot?.enabled === true;
  const lastRun = aiStatus.last_run;

  return (
    <div className="space-y-4" data-testid="settings-ai-discovery-panel">
      <Card size="small" data-testid="ai-status-card" title="发现状态">
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <Typography.Text type="secondary">上次发现时间</Typography.Text>
            <span data-testid="ai-status-last-run" style={{ color: token.colorText }}>
              {lastRun
                ? `${formatTime(lastRun.started_at)}（${lastRunStatusText(lastRun.status)}）`
                : "尚未运行"}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <Typography.Text type="secondary">待处理变更授权文档</Typography.Text>
            <span data-testid="ai-status-pending-delta" className="tabular-nums">
              {aiStatus.pending_delta_docs_count} 篇
            </span>
          </div>
          <div className="flex items-center gap-2 pt-1">
            <Button
              type="primary"
              size="small"
              onClick={() => discoveryMutation.mutate()}
              loading={discoveryMutation.isPending}
              disabled={!discoverySlotReady}
              data-testid="btn-run-incremental-discovery"
            >
              对已授权域增量发现
            </Button>
            {!discoverySlotReady ? (
              <Typography.Text type="secondary" data-testid="ai-discovery-slot-disabled-hint">
                发现模型未配置，请先在「模型」页检查 .env
              </Typography.Text>
            ) : null}
          </div>
        </div>
      </Card>

      <Card size="small" data-testid="ai-preferences-card" title="策略开关">
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-3">
            <Typography.Text>同义词归并建议</Typography.Text>
            <Switch
              checked={aiStatus.ai_preferences.enable_synonym_clustering}
              loading={prefsMutation.isPending}
              aria-label="同义词归并建议"
              onChange={(next) => prefsMutation.mutate({ enable_synonym_clustering: next })}
              data-testid="pref-switch-synonym"
            />
          </div>
          <div className="flex items-center justify-between gap-3">
            <Typography.Text>候选关系抽取</Typography.Text>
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

      <Card size="small" data-testid="ai-prompt-prefix-card" title="自定义提示词前缀">
        <div className="space-y-3">
          <div className="space-y-1">
            <Typography.Text type="secondary">发现提示词前缀</Typography.Text>
            <Input.TextArea
              value={prefixDraft.discovery}
              onChange={(e) => setPrefixDraft((prev) => ({ ...prev, discovery: e.target.value }))}
              placeholder="可选：附加到发现提示词开头的自定义要求"
              autoSize={{ minRows: 2, maxRows: 6 }}
              maxLength={500}
              aria-label="发现提示词前缀"
              data-testid="ai-discovery-prefix-input"
            />
          </div>
          <div className="space-y-1">
            <Typography.Text type="secondary">综述风格前缀</Typography.Text>
            <Input.TextArea
              value={prefixDraft.wiki}
              onChange={(e) => setPrefixDraft((prev) => ({ ...prev, wiki: e.target.value }))}
              placeholder="可选：附加到综述起草提示词开头的风格要求"
              autoSize={{ minRows: 2, maxRows: 6 }}
              maxLength={500}
              aria-label="综述风格前缀"
              data-testid="ai-wiki-prefix-input"
            />
          </div>
          <Button
            size="small"
            type="primary"
            disabled={!prefixDirty}
            loading={savePrefixMutation.isPending}
            onClick={() => savePrefixMutation.mutate(prefixDraft)}
            data-testid="btn-save-ai-preferences"
          >
            保存
          </Button>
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
