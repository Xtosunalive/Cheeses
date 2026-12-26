import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Divider, Spin, Typography, theme } from "antd";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";
import { ModelSlotCard, StatusDot, toChineseModelError } from "./ModelSlotCard";

const AI_STATUS_STALE_TIME_MS = 15_000;

export function ModelsPanel() {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const delayedRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const aiStatusQuery = useQuery({
    queryKey: queryKeys.aiStatus,
    queryFn: apiClient.getAiStatus,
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
  const indexedCount = aiStatus.embedding_indexed_count ?? 0;
  const isolatedCount = aiStatus.embedding_isolated_count ?? 0;
  const lastError = aiStatus.embedding_last_error ?? null;
  const translatedLastError = lastError
    ? toChineseModelError(lastError, "向量索引同步异常，请检查模型配置或查看运行日志。")
    : null;
  const alertTitle = translatedLastError
    ? isolatedCount > 0
      ? `索引异常：${translatedLastError}（已隔离异常片段：${isolatedCount}）`
      : `索引异常：${translatedLastError}`
    : isolatedCount > 0
      ? `已隔离异常片段：${isolatedCount}`
      : null;

  return (
    <div className="flex flex-col gap-4" data-testid="settings-models-panel">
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
        baseUrlPlaceholder="例如：http://127.0.0.1:11434/v1"
        modelPlaceholder="例如：bge-m3"
        emptyKeyPlaceholder="本机服务可留空"
        buildSavePayload={(patch) => ({ overrides: { embedding: patch } })}
        extractSavedEntry={(res) => res.ai_models_config.overrides.embedding}
        onSaved={scheduleDelayedAiStatusRefresh}
      >
        <Divider style={{ margin: "4px 0" }} />
        <div className="flex flex-col gap-2" data-testid="embedding-index-section">
          {embeddingEnabled ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <StatusDot
                color={
                  embeddingSyncing
                    ? token.colorWarning
                    : translatedLastError
                      ? token.colorTextTertiary
                      : token.colorSuccess
                }
                label={embeddingSyncing ? "索引更新中…" : `已索引 ${indexedCount} 段`}
                testId="embedding-index-status"
              />
              <Button
                size="small"
                loading={syncEmbeddingMutation.isPending || embeddingSyncing}
                icon={<RefreshCw />}
                onClick={() => syncEmbeddingMutation.mutate()}
                data-testid="btn-embedding-sync-now"
              >
                立即更新
              </Button>
            </div>
          ) : (
            <Typography.Text type="secondary" data-testid="embedding-unconfigured-hint">
              配置并保存上方模型后自动开启增量索引
            </Typography.Text>
          )}
          {alertTitle ? (
            <Alert
              type={translatedLastError ? "error" : "warning"}
              showIcon
              title={alertTitle}
              data-testid="embedding-index-alert"
            />
          ) : null}
        </div>
      </ModelSlotCard>
    </div>
  );
}
