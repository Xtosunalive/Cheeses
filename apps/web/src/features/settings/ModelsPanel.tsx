import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type { LocalModelProbeItem } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, Divider, Spin, Typography } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { EmbeddingIndexStatus } from "./EmbeddingIndexStatus";
import { LocalModelProbeCard } from "./LocalModelProbeCard";
import { ModelSlotCard, type ModelSlotPrefillDraft, toChineseModelError } from "./ModelSlotCard";

const AI_STATUS_STALE_TIME_MS = 15_000;

export function ModelsPanel() {
  const queryClient = useQueryClient();
  const delayedRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prefillSeqRef = useRef(0);
  const [chatPrefill, setChatPrefill] = useState<ModelSlotPrefillDraft | null>(null);
  const [embeddingPrefill, setEmbeddingPrefill] = useState<ModelSlotPrefillDraft | null>(null);

  const handleFillLocalModel = useCallback((item: LocalModelProbeItem) => {
    prefillSeqRef.current += 1;
    const nextDraft: ModelSlotPrefillDraft = {
      seq: prefillSeqRef.current,
      baseUrl: item.base_url,
      model: item.model,
    };
    if (item.kind === "embedding") {
      setEmbeddingPrefill(nextDraft);
    } else {
      setChatPrefill(nextDraft);
    }
  }, []);

  const aiStatusQuery = useQuery({
    queryKey: queryKeys.aiStatus,
    queryFn: apiClient.getAiStatus,
    staleTime: AI_STATUS_STALE_TIME_MS,
  });
  const systemStatusQuery = useQuery({
    queryKey: queryKeys.systemStatus,
    queryFn: apiClient.getSystemStatus,
    staleTime: AI_STATUS_STALE_TIME_MS,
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

  const syncEmbeddingMutation = useMutation({
    mutationFn: () => apiClient.updateAiModels({ sync_embedding_now: true }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.aiStatus });
      scheduleDelayedAiStatusRefresh();
      toast.success("已触发向量索引增量更新");
    },
    onError: (err) => {
      toast.error(
        toChineseModelError(
          err instanceof Error ? err.message : undefined,
          "触发向量索引更新失败，请重试。",
        ),
      );
    },
  });

  if (aiStatusQuery.isLoading) {
    return (
      <div className="flex flex-col gap-4" data-testid="settings-models-panel">
        <Card size="small" data-testid="ai-chat-model-card">
          <div className="flex justify-center py-6">
            <Spin />
          </div>
        </Card>
      </div>
    );
  }

  if (aiStatusQuery.isError || !aiStatusQuery.data) {
    return (
      <div className="flex flex-col gap-4" data-testid="settings-models-panel">
        <Card size="small" data-testid="ai-chat-model-card">
          <QueryErrorState
            error={aiStatusQuery.error}
            onRetry={() => void aiStatusQuery.refetch()}
            compact
            testId="settings-models-error"
          />
        </Card>
      </div>
    );
  }

  const aiStatus = aiStatusQuery.data;
  const defaultConfig = aiStatus.ai_models_config?.default_model;
  const embeddingConfig = aiStatus.ai_models_config?.overrides?.embedding;
  const embeddingSlot = aiStatus.models.find((s) => s.task === "embedding");
  const embeddingEnabled = embeddingSlot?.enabled === true;

  return (
    <div className="flex flex-col gap-4" data-testid="settings-models-panel">
      <LocalModelProbeCard onFill={handleFillLocalModel} />

      <ModelSlotCard
        title="对话模型"
        cardTestId="ai-chat-model-card"
        testIdPrefix="default-model"
        saveTestId="btn-save-default-model"
        clearKeyTestId="btn-clear-default-model-key"
        task="chat"
        dirtySessionKey="settings-ai-chat-model"
        dirtyLabel="对话模型配置的未保存修改"
        config={defaultConfig}
        prefillDraft={chatPrefill}
        baseUrlPlaceholder="例如：https://api.openai.com/v1"
        modelPlaceholder="例如：gpt-4o-mini 或 deepseek-chat"
        emptyKeyPlaceholder="粘贴你的 API Key（本机服务可留空）"
        buildSavePayload={(patch) => ({ default_model: patch })}
        extractSavedEntry={(res) => res.ai_models_config.default_model}
      />

      <ModelSlotCard
        title="向量模型（Embedding）"
        cardTestId="ai-embedding-model-card"
        testIdPrefix="embedding-model"
        saveTestId="btn-save-embedding-model"
        clearKeyTestId="btn-clear-embedding-model-key"
        task="embedding"
        dirtySessionKey="settings-ai-embedding-model"
        dirtyLabel="向量模型配置的未保存修改"
        config={embeddingConfig}
        prefillDraft={embeddingPrefill}
        baseUrlPlaceholder="例如：http://127.0.0.1:11434/v1"
        modelPlaceholder="例如：bge-m3"
        emptyKeyPlaceholder="本机服务可留空"
        buildSavePayload={(patch) => ({ overrides: { embedding: patch } })}
        extractSavedEntry={(res) => res.ai_models_config.overrides.embedding}
        onSaved={scheduleDelayedAiStatusRefresh}
      >
        <Divider style={{ margin: "4px 0" }} />
        <div className="flex flex-col gap-2" data-testid="embedding-index-section">
          <EmbeddingIndexStatus
            aiStatus={aiStatus}
            systemStatusQuery={systemStatusQuery}
            syncing={embeddingSyncing}
            syncPending={syncEmbeddingMutation.isPending}
            onSync={() => syncEmbeddingMutation.mutate()}
            showEmbeddingIndex={embeddingEnabled}
          />
          {!embeddingEnabled ? (
            <Typography.Text type="secondary" data-testid="embedding-unconfigured-hint">
              关键词索引独立维护；配置并保存上方模型后开启语义索引
            </Typography.Text>
          ) : null}
        </div>
      </ModelSlotCard>
    </div>
  );
}
