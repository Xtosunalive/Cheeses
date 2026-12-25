import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { SettingsPanel } from "@/lib/router";
import { toast } from "@/lib/toast";
import type { AiModelSlot, AiStatusResponse } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Switch, Typography, theme } from "antd";
import { useState } from "react";

function StatusDot({ color, label, testId }: { color: string; label: string; testId?: string }) {
  return (
    <span className="inline-flex items-center gap-1.5" data-testid={testId}>
      <span
        aria-hidden="true"
        className="h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: color }}
      />
      <Typography.Text type="secondary">{label}</Typography.Text>
    </span>
  );
}

function UnconfiguredModelHint(props: {
  label: string;
  testId: string;
  gotoTestId: string;
  onNavigatePanel?: (p: SettingsPanel) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid={props.testId}>
      <Typography.Text type="secondary">{props.label}</Typography.Text>
      {props.onNavigatePanel ? (
        <Button
          type="link"
          size="small"
          className="px-0"
          onClick={() => props.onNavigatePanel?.("models")}
          data-testid={props.gotoTestId}
        >
          去配置模型
        </Button>
      ) : null}
    </div>
  );
}

export function EmbeddingIndexSection(props: {
  readonly slot?: AiModelSlot;
  readonly indexEnabled: boolean;
  readonly indexedCount: number;
  readonly syncing: boolean;
  readonly isolatedCount: number;
  readonly lastError: string | null;
  readonly onEmbeddingSyncTriggered?: () => void;
  readonly onNavigatePanel?: (panel: SettingsPanel) => void;
}) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const [toggleError, setToggleError] = useState<string | null>(null);
  const slotReady = props.slot?.enabled === true;

  const toggleMutation = useMutation({
    mutationFn: (next: boolean) => apiClient.updateAiModels({ embedding_index_enabled: next }),
    onSuccess: async (res, next) => {
      setToggleError(null);
      queryClient.setQueryData<AiStatusResponse>(queryKeys.aiStatus, (prev) =>
        prev
          ? {
              ...prev,
              models: res.models,
              ai_models_config: res.ai_models_config,
              embedding_index_enabled: res.embedding_index_enabled ?? next,
            }
          : prev,
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.aiStatus });
      if (next) {
        props.onEmbeddingSyncTriggered?.();
      }
      toast.success(next ? "已开启语义检索向量索引" : "已关闭语义检索向量索引");
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : "切换向量索引失败，请重试。";
      setToggleError(msg);
      toast.error(msg);
    },
  });

  const syncMutation = useMutation({
    mutationFn: () => apiClient.updateAiModels({ embedding_index_enabled: true }),
    onSuccess: async () => {
      setToggleError(null);
      await queryClient.invalidateQueries({ queryKey: queryKeys.aiStatus });
      props.onEmbeddingSyncTriggered?.();
      toast.success("已触发语义索引增量更新");
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : "触发语义索引更新失败，请重试。";
      toast.error(msg);
    },
  });

  return (
    <div className="flex flex-col gap-2" data-testid="embedding-index-section">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Typography.Text strong className="block">
            语义检索向量索引
          </Typography.Text>
          {!slotReady ? (
            <UnconfiguredModelHint
              label="未配置语义检索模型，请先在「模型」页填写。"
              testId="embedding-unconfigured-hint"
              gotoTestId="embedding-goto-models"
              onNavigatePanel={props.onNavigatePanel}
            />
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <Typography.Text type="secondary" className="micro">
                模型：{props.slot?.model}
              </Typography.Text>
              {props.lastError ? (
                <StatusDot
                  color={token.colorError}
                  label={`索引异常：${props.lastError}`}
                  testId="embedding-last-error"
                />
              ) : !props.indexEnabled ? (
                <StatusDot
                  color={token.colorTextTertiary}
                  label="已关闭"
                  testId="embedding-index-status"
                />
              ) : null}
              {props.isolatedCount > 0 ? (
                <Typography.Text
                  type="secondary"
                  className="micro"
                  data-testid="embedding-isolated-count"
                >
                  已隔离异常片段：{props.isolatedCount}
                </Typography.Text>
              ) : null}
            </div>
          )}
        </div>
        <Switch
          aria-label="语义检索向量索引"
          checked={props.indexEnabled}
          disabled={!slotReady}
          loading={toggleMutation.isPending}
          onChange={(next) => toggleMutation.mutate(next)}
          data-testid="embedding-index-switch"
        />
      </div>
      {slotReady && props.indexEnabled ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <StatusDot
            color={
              props.syncing
                ? token.colorWarning
                : props.lastError
                  ? token.colorTextTertiary
                  : token.colorSuccess
            }
            label={props.syncing ? "正在更新语义索引" : `已建向量 ${props.indexedCount}`}
            testId="embedding-index-status"
          />
          <Button
            size="small"
            loading={syncMutation.isPending || props.syncing}
            onClick={() => syncMutation.mutate()}
            data-testid="btn-embedding-sync-now"
          >
            立即更新
          </Button>
        </div>
      ) : null}
      {toggleError ? (
        <Alert type="error" showIcon title={toggleError} data-testid="embedding-toggle-error" />
      ) : null}
    </div>
  );
}
