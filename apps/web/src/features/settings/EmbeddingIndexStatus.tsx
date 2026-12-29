import type { AiStatusResponse, SystemStatusResponse } from "@cheeses/shared";
import type { UseQueryResult } from "@tanstack/react-query";
import { Alert, Button, Typography, theme } from "antd";
import { RefreshCw } from "lucide-react";
import { StatusDot, toChineseModelError } from "./ModelSlotCard";

export function EmbeddingIndexStatus({
  aiStatus,
  systemStatusQuery,
  syncing,
  syncPending,
  onSync,
  showEmbeddingIndex = true,
}: {
  aiStatus: AiStatusResponse;
  systemStatusQuery: UseQueryResult<SystemStatusResponse>;
  syncing: boolean;
  syncPending: boolean;
  onSync: () => void;
  showEmbeddingIndex?: boolean;
}) {
  const { token } = theme.useToken();
  const isolatedCount = aiStatus.embedding_isolated_count ?? 0;
  const lastError = aiStatus.embedding_last_error ?? null;
  const systemStatus = systemStatusQuery.data;
  const keywordQueryError =
    systemStatusQuery.error instanceof Error
      ? systemStatusQuery.error.message
      : systemStatusQuery.error
        ? "关键词索引状态查询失败"
        : null;
  const keywordError = systemStatusQuery.isError
    ? (keywordQueryError ?? "关键词索引状态查询失败")
    : (systemStatus?.load_error ?? null);
  const staleSummaryCount = aiStatus.stale_summary_docs_count ?? 0;
  const translatedLastError = lastError
    ? toChineseModelError(lastError, "向量索引同步异常，请检查模型配置或查看运行日志。")
    : null;
  const alertTitle = translatedLastError
    ? isolatedCount > 0
      ? `索引异常：${translatedLastError}，已隔离异常片段 ${isolatedCount}`
      : `索引异常：${translatedLastError}`
    : isolatedCount > 0
      ? `已隔离异常片段 ${isolatedCount}`
      : null;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <StatusDot
          color={
            keywordError
              ? token.colorError
              : systemStatusQuery.isLoading
                ? token.colorTextTertiary
                : token.colorSuccess
          }
          label={
            keywordError
              ? "关键词索引状态异常"
              : systemStatusQuery.isLoading
                ? "关键词索引状态加载中…"
                : `关键词索引 ${systemStatus?.counts.docs ?? 0} 篇`
          }
          testId="keyword-index-status"
        />
        {showEmbeddingIndex ? (
          <Button
            size="small"
            loading={syncPending || syncing}
            icon={<RefreshCw />}
            onClick={onSync}
            data-testid="btn-embedding-sync-now"
          >
            立即更新
          </Button>
        ) : null}
      </div>
      {showEmbeddingIndex ? (
        <div className="flex flex-wrap items-center gap-4">
          <StatusDot
            color={
              syncing
                ? token.colorWarning
                : translatedLastError
                  ? token.colorError
                  : token.colorSuccess
            }
            label={
              syncing
                ? "语义索引更新中…"
                : translatedLastError
                  ? "语义索引异常"
                  : `语义索引 ${aiStatus.embedding_indexed_count ?? 0} 条`
            }
            testId="embedding-index-status"
          />
          <StatusDot
            color={staleSummaryCount > 0 ? token.colorWarning : token.colorSuccess}
            label={
              staleSummaryCount > 0 ? `旧摘要已失效 ${staleSummaryCount} 篇` : "旧摘要均为最新"
            }
            testId="summary-freshness-status"
          />
        </div>
      ) : null}
      {showEmbeddingIndex && alertTitle ? (
        <Alert
          type={translatedLastError ? "error" : "warning"}
          showIcon
          title={alertTitle}
          data-testid="embedding-index-alert"
        />
      ) : null}
      {keywordError ? (
        <Alert
          type="error"
          showIcon
          title={keywordError}
          action={
            <Button
              size="small"
              onClick={() => void systemStatusQuery.refetch()}
              data-testid="keyword-index-alert-retry"
            >
              重试
            </Button>
          }
          data-testid="keyword-index-alert"
        />
      ) : null}
    </div>
  );
}
