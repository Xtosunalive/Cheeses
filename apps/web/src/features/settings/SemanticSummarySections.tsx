import { ZoneDocTreePicker } from "@/components/shell/ZoneDocTreePicker";
import { ApiClientError, apiClient } from "@/lib/api-client";
import {
  formatSummaryErrorMessage,
  formatSummaryQueueRejectReason,
  v38ApiClient,
} from "@/lib/api-client-v38";
import { queryKeys } from "@/lib/query-keys";
import type { SettingsPanel } from "@/lib/router";
import { toast } from "@/lib/toast";
import type {
  AiModelSlot,
  AiStatusResponse,
  DocumentTreeNode,
  SummaryQueueStatus,
} from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Switch, Tooltip, Typography, theme } from "antd";
import { Save } from "lucide-react";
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

export function UnconfiguredModelHint(props: {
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

export function SummaryQueueSection({
  queue,
  consentEnabled,
}: {
  readonly queue?: SummaryQueueStatus;
  readonly consentEnabled: boolean;
}) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const queueAction = useMutation({
    mutationFn: (mode: "run" | "retry" | "pause") =>
      mode === "pause"
        ? v38ApiClient.pauseSummaryQueue()
        : mode === "retry"
          ? v38ApiClient.retrySummaryQueue({ force_retry_failed: true })
          : v38ApiClient.runSummaryQueue(),
    onSuccess: async (res, mode) => {
      if (res.accepted)
        toast.success(
          mode === "pause"
            ? "已暂停分层摘要更新，已生成的摘要已保留"
            : mode === "retry"
              ? "已重新提交失败片段"
              : "已启动分层摘要更新",
        );
      else toast.info(formatSummaryQueueRejectReason(res.reason));
      await queryClient.invalidateQueries({ queryKey: queryKeys.summaryQueueStatus });
    },
    onError: (err, mode) =>
      toast.error(
        err instanceof ApiClientError
          ? err.message
          : mode === "pause"
            ? "暂停失败，请重试。"
            : mode === "retry"
              ? "重试失败，请稍后再试。"
              : "启动摘要更新失败，请重试。",
      ),
  });

  if (!queue || !queue.enabled || !consentEnabled) {
    return (
      <StatusDot
        color={token.colorTextTertiary}
        label="当前已关闭"
        testId="summary-queue-disabled"
      />
    );
  }
  if (queue.state === "running") {
    const docHint = queue.current_relative_path ? ` · ${queue.current_relative_path}` : "";
    return (
      <div
        className="flex flex-wrap items-center justify-between gap-2"
        data-testid="summary-queue-running"
      >
        <StatusDot
          color={token.colorWarning}
          label={`生成中（${queue.processed_count} / ${queue.total_count}）${docHint}`}
        />
        <Button
          size="small"
          loading={queueAction.isPending}
          onClick={() => queueAction.mutate("pause")}
          data-testid="btn-pause-summary-queue"
        >
          暂停
        </Button>
      </div>
    );
  }
  if (
    queue.state === "interrupted" ||
    queue.state === "failed" ||
    queue.failed_count > 0 ||
    Boolean(queue.last_error)
  ) {
    const isInterrupted = queue.state === "interrupted";
    const interruptedTitle =
      queue.last_error === "user_paused"
        ? "已暂停，已生成的摘要已保留，可随时继续更新"
        : "上次重启时有未完成的更新任务，已暂停等待手动继续";
    return (
      <Alert
        type={isInterrupted ? "warning" : "error"}
        showIcon
        title={isInterrupted ? interruptedTitle : formatSummaryErrorMessage(queue.last_error)}
        description={
          !isInterrupted && queue.failed_count > 0 ? `失败片段：${queue.failed_count}` : undefined
        }
        action={
          <Button
            size="small"
            loading={queueAction.isPending}
            onClick={() => queueAction.mutate(isInterrupted ? "run" : "retry")}
            data-testid={isInterrupted ? "btn-resume-summary-queue" : "btn-retry-summary-queue"}
          >
            {isInterrupted ? "继续更新" : "重试"}
          </Button>
        }
        data-testid={isInterrupted ? "summary-queue-interrupted" : "summary-queue-failed"}
      />
    );
  }

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2"
      data-testid="summary-queue-idle"
    >
      <StatusDot
        color={token.colorSuccess}
        label={
          queue.state === "completed" && queue.total_count > 0
            ? `已完成（${queue.processed_count} / ${queue.total_count}）`
            : "已开启"
        }
      />
      <Button
        size="small"
        loading={queueAction.isPending}
        onClick={() => queueAction.mutate("run")}
        data-testid="btn-run-summary-queue"
      >
        立即更新
      </Button>
    </div>
  );
}

export function LocalSummaryScopePicker(props: {
  readonly tree: readonly DocumentTreeNode[];
  readonly effectiveLocal: readonly string[];
  readonly scopeDirty: boolean;
  readonly saving: boolean;
  readonly onDraftChange: (prefixes: readonly string[]) => void;
  readonly onSave: () => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <Typography.Text type="secondary" className="micro">
          本机目录（留空则覆盖全库可见笔记）
        </Typography.Text>
        <Tooltip title="保存目录范围并更新许可" trigger={["hover", "focus"]}>
          <Button
            size="small"
            aria-label="保存目录范围并更新许可"
            icon={<Save />}
            disabled={!props.scopeDirty}
            loading={props.saving}
            onClick={props.onSave}
            data-testid="summary-save-local-scope"
          />
        </Tooltip>
      </div>
      <ZoneDocTreePicker
        tree={props.tree}
        linkedDocIds={[]}
        linkedDirPrefixes={[...props.effectiveLocal]}
        onChange={(next) => props.onDraftChange(next.linkedDirPrefixes)}
      />
    </div>
  );
}
