import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { v38ApiClient } from "@/lib/api-client-v38";
import { invalidateV38Caches, queryKeys } from "@/lib/query-keys";
import type { SettingsPanel } from "@/lib/router";
import { toast } from "@/lib/toast";
import { useDirtySessionRegistration } from "@/lib/unsaved-guard";
import type { DocumentTreeNode, SummaryConsentView, SummaryQueueStatus } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Card, Divider, Spin, Switch, Typography } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  EmbeddingIndexSection,
  LocalSummaryScopePicker,
  SummaryQueueSection,
  UnconfiguredModelHint,
} from "./SemanticSummarySections";

const serializePrefixes = (prefixes: readonly string[]) => [...prefixes].sort().join("|");
function formatCloudScope(prefixes: readonly string[], docCount: number): string {
  const parts = [...prefixes];
  if (docCount > 0) parts.push(`单篇 ${docCount}`);
  return parts.join("、");
}

/**
 * v3.8 W5 语义索引与分层摘要配置卡（UI-R9-04 / ADR-122 / ADR-128）：
 * - Embedding 向量索引按库显式开关（默认关），展示隔离异常数与失败原因；
 * - L0/L1 分层摘要按库显式许可开关（关闭即清旧摘要缓存），展示库名、范围、去向与失效原因；
 * - 单飞队列诚实区分：未开启 / 运行中 / 已中断（继续更新）/ 失败（重试）/ 空闲（立即更新）。
 */

export interface SemanticSummaryCardProps {
  readonly libraryName?: string;
  readonly directoryTree?: readonly DocumentTreeNode[];
  readonly onNavigatePanel?: (panel: SettingsPanel) => void;
}

function SummaryConsentSection(props: {
  readonly libraryName: string;
  readonly directoryTree: readonly DocumentTreeNode[];
  readonly consent?: SummaryConsentView;
  readonly queue?: SummaryQueueStatus;
  readonly isLoading: boolean;
  readonly error: unknown;
  readonly onRetry: () => void;
  readonly onNavigatePanel?: (panel: SettingsPanel) => void;
}) {
  const { consent } = props;
  const queryClient = useQueryClient();
  const [localDraft, setLocalDraft] = useState<readonly string[] | null>(null);
  const isLocal = consent?.active_destination === "local_loopback";
  const isCloud = consent?.active_destination === "cloud_api";

  const policyQuery = useQuery({
    queryKey: queryKeys.accessPolicy,
    queryFn: apiClient.getAccessPolicy,
    enabled: isCloud,
  });
  const savedLocalPrefixes = useMemo(
    () => (consent?.local_dir_prefixes ?? []).map((p) => p.replace(/\/+$/, "")),
    [consent?.local_dir_prefixes],
  );
  const effectiveLocal = localDraft ?? savedLocalPrefixes;
  const scopeDirty =
    localDraft !== null && serializePrefixes(localDraft) !== serializePrefixes(savedLocalPrefixes);
  useDirtySessionRegistration(
    "settings-summary-local-scope",
    scopeDirty,
    "分层摘要本机目录范围的未保存修改",
  );
  const cloudPrefixes = consent?.enabled
    ? consent.cloud_dir_prefixes
    : (policyQuery.data?.access_policy.ai_processing.allowed_dir_prefixes ?? []);
  const cloudDocCount = consent?.enabled
    ? consent.cloud_doc_ids.length
    : (policyQuery.data?.access_policy.ai_processing.allowed_doc_ids.length ?? 0);
  const cloudScopeEmpty =
    isCloud && policyQuery.isSuccess && cloudPrefixes.length === 0 && cloudDocCount === 0;

  const enableMutation = useMutation({
    mutationFn: () =>
      v38ApiClient.enableSummaryConsent(isLocal ? { local_dir_prefixes: [...effectiveLocal] } : {}),
    onSuccess: async (res) => {
      setLocalDraft(null);
      queryClient.setQueryData(queryKeys.summaryConsent, res);
      invalidateV38Caches(queryClient);
      toast.success("已开启分层摘要生成");
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "开启分层摘要失败，请重试。");
    },
  });

  const disableMutation = useMutation({
    mutationFn: () => v38ApiClient.disableSummaryConsent(),
    onSuccess: async (res) => {
      setLocalDraft(null);
      queryClient.setQueryData(queryKeys.summaryConsent, res);
      invalidateV38Caches(queryClient);
      toast.success("已关闭分层摘要生成");
    },
    onError: (err) =>
      toast.error(err instanceof ApiClientError ? err.message : "关闭分层摘要失败，请重试。"),
  });

  if (props.isLoading) {
    return (
      <div className="flex justify-center py-4">
        <Spin />
      </div>
    );
  }
  if (props.error || !consent) {
    return (
      <QueryErrorState
        error={props.error}
        onRetry={props.onRetry}
        compact
        testId="summary-status-error"
      />
    );
  }

  const destLabel = isLocal ? "本机回环" : isCloud ? "云端服务" : "未配置";
  const scopeLabel = isLocal
    ? effectiveLocal.length > 0
      ? effectiveLocal.join("、")
      : "全库可访问笔记"
    : formatCloudScope(cloudPrefixes, cloudDocCount) || "暂无（先在「允许范围」添加目录或文档）";

  return (
    <div className="flex flex-col gap-3" data-testid="summary-consent-section">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Typography.Text strong className="block">
            L0/L1 分层摘要
          </Typography.Text>
          {consent.model_configured ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Typography.Text type="secondary" className="micro">
                当前库：{props.libraryName || "当前知识库"}
              </Typography.Text>
              <Typography.Text type="secondary" className="micro" data-testid="summary-destination">
                去向：{destLabel}
                {consent.active_model ? `（${consent.active_model}）` : ""}
              </Typography.Text>
              <Typography.Text type="secondary" className="micro" data-testid="summary-scope-text">
                范围：{scopeLabel}
              </Typography.Text>
            </div>
          ) : (
            <UnconfiguredModelHint
              label="未配置摘要模型，请先在「模型」页填写。"
              testId="summary-unconfigured-hint"
              gotoTestId="summary-goto-models"
              onNavigatePanel={props.onNavigatePanel}
            />
          )}
        </div>
        <Switch
          aria-label="L0/L1 分层摘要"
          checked={consent.enabled}
          disabled={!consent.model_configured || (!consent.enabled && cloudScopeEmpty)}
          loading={enableMutation.isPending || disableMutation.isPending}
          onChange={(next) => (next ? enableMutation.mutate() : disableMutation.mutate())}
          data-testid="summary-consent-switch"
        />
      </div>

      {consent.invalidation_reason ? (
        <Alert
          type="warning"
          showIcon
          title={consent.invalidation_reason}
          description="请重新开启开关以确认当前配置。"
          data-testid="summary-invalidation-alert"
        />
      ) : null}

      {consent.model_configured && isLocal ? (
        <LocalSummaryScopePicker
          tree={props.directoryTree}
          effectiveLocal={effectiveLocal}
          scopeDirty={scopeDirty}
          saving={enableMutation.isPending}
          onDraftChange={setLocalDraft}
          onSave={() => enableMutation.mutate()}
        />
      ) : null}

      {consent.model_configured ? (
        <SummaryQueueSection queue={props.queue} consentEnabled={consent.enabled} />
      ) : null}
    </div>
  );
}

export function SemanticSummaryCard({
  libraryName: libraryNameProp,
  directoryTree: directoryTreeProp,
  onNavigatePanel,
}: SemanticSummaryCardProps) {
  const queryClient = useQueryClient();
  const delayedRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aiStatusQuery = useQuery({
    queryKey: queryKeys.aiStatus,
    queryFn: apiClient.getAiStatus,
    staleTime: 15_000,
  });

  const embeddingSyncing = aiStatusQuery.data?.embedding_syncing === true;
  useEffect(() => {
    if (!embeddingSyncing) return;
    const timer = setInterval(() => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.aiStatus });
    }, 1500);
    return () => clearInterval(timer);
  }, [embeddingSyncing, queryClient]);

  useEffect(() => {
    return () => {
      if (delayedRefreshTimerRef.current !== null) {
        clearTimeout(delayedRefreshTimerRef.current);
      }
    };
  }, []);

  const scheduleDelayedAiStatusRefresh = useCallback(() => {
    if (delayedRefreshTimerRef.current !== null) {
      clearTimeout(delayedRefreshTimerRef.current);
    }
    delayedRefreshTimerRef.current = setTimeout(() => {
      delayedRefreshTimerRef.current = null;
      void queryClient.invalidateQueries({ queryKey: queryKeys.aiStatus });
    }, 600);
  }, [queryClient]);

  const librariesQuery = useQuery({
    queryKey: queryKeys.libraries,
    queryFn: () => apiClient.listLibraries(),
    enabled: libraryNameProp === undefined,
  });
  const treeQuery = useQuery({
    queryKey: queryKeys.documentsTree(),
    queryFn: () => apiClient.getDocumentsTree(),
    enabled: directoryTreeProp === undefined,
  });
  const consentQuery = useQuery({
    queryKey: queryKeys.summaryConsent,
    queryFn: v38ApiClient.getSummaryConsent,
  });
  const queueQuery = useQuery({
    queryKey: queryKeys.summaryQueueStatus,
    queryFn: v38ApiClient.getSummaryQueueStatus,
    refetchInterval: (q) => (q.state.data?.state === "running" ? 3000 : false),
  });

  if (aiStatusQuery.isLoading) {
    return (
      <Card size="small" title="语义索引与分层摘要" data-testid="semantic-summary-card">
        <div className="flex justify-center py-6">
          <Spin />
        </div>
      </Card>
    );
  }
  if (aiStatusQuery.isError || !aiStatusQuery.data) {
    return (
      <Card size="small" title="语义索引与分层摘要" data-testid="semantic-summary-card">
        <QueryErrorState
          error={aiStatusQuery.error}
          onRetry={() => void aiStatusQuery.refetch()}
          compact
          testId="semantic-summary-error"
        />
      </Card>
    );
  }

  const aiStatus = aiStatusQuery.data;
  const resolvedLibraryName =
    libraryNameProp ??
    librariesQuery.data?.libraries.find((l) => l.id === librariesQuery.data?.active_library_id)
      ?.display_name ??
    "";
  return (
    <Card size="small" title="语义索引与分层摘要" data-testid="semantic-summary-card">
      <div className="flex flex-col">
        <EmbeddingIndexSection
          slot={aiStatus.models.find((s) => s.task === "embedding")}
          indexEnabled={aiStatus.embedding_index_enabled === true}
          indexedCount={aiStatus.embedding_indexed_count ?? 0}
          syncing={aiStatus.embedding_syncing === true}
          isolatedCount={aiStatus.embedding_isolated_count ?? 0}
          lastError={aiStatus.embedding_last_error ?? null}
          onEmbeddingSyncTriggered={scheduleDelayedAiStatusRefresh}
          onNavigatePanel={onNavigatePanel}
        />
        <Divider className="my-3" />
        <SummaryConsentSection
          libraryName={resolvedLibraryName}
          directoryTree={directoryTreeProp ?? treeQuery.data?.tree ?? []}
          consent={consentQuery.data}
          queue={queueQuery.data}
          isLoading={consentQuery.isLoading || queueQuery.isLoading}
          error={consentQuery.error ?? queueQuery.error}
          onRetry={() => {
            void consentQuery.refetch();
            void queueQuery.refetch();
          }}
          onNavigatePanel={onNavigatePanel}
        />
      </div>
    </Card>
  );
}
