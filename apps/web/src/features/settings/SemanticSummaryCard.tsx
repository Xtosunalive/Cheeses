import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { SettingsPanel } from "@/lib/router";
import type { DocumentTreeNode } from "@cheeses/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, Spin } from "antd";
import { useCallback, useEffect, useRef } from "react";
import { EmbeddingIndexSection } from "./SemanticSummarySections";

/**
 * v3.8 W5 语义索引配置卡（UI-R9-04 / ADR-122 / ADR-128）：
 * - Embedding 向量索引按库显式开关（默认关），展示隔离异常数与失败原因。
 */

export interface SemanticSummaryCardProps {
  readonly libraryName?: string;
  readonly directoryTree?: readonly DocumentTreeNode[];
  readonly onNavigatePanel?: (panel: SettingsPanel) => void;
}

export function SemanticSummaryCard({ onNavigatePanel }: SemanticSummaryCardProps) {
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
      </div>
    </Card>
  );
}
