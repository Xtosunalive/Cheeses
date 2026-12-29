import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { useQuery } from "@tanstack/react-query";
import { Card, List, Spin, Typography } from "antd";

const STALE_TIME_MS = 30_000;

function piiModeLabel(mode: string): string {
  return mode === "skip_document" ? "含隐私则跳过" : "自动隐藏后还原";
}

export function McpSafetyScopeCard() {
  const settingsQuery = useQuery({
    queryKey: queryKeys.settings,
    queryFn: apiClient.getSettings,
    staleTime: STALE_TIME_MS,
  });
  const securityQuery = useQuery({
    queryKey: queryKeys.securitySettings,
    queryFn: apiClient.getSecuritySettings,
    staleTime: STALE_TIME_MS,
  });
  const aiStatusQuery = useQuery({
    queryKey: queryKeys.aiStatus,
    queryFn: apiClient.getAiStatus,
    staleTime: STALE_TIME_MS,
  });
  const isLoading = settingsQuery.isPending || securityQuery.isPending || aiStatusQuery.isPending;
  const isError = settingsQuery.isError || securityQuery.isError || aiStatusQuery.isError;
  const error = settingsQuery.error ?? securityQuery.error ?? aiStatusQuery.error;
  const excludedPaths = settingsQuery.data?.ignore_paths ?? [];
  const pii = securityQuery.data?.pii;
  const chatEgress = aiStatusQuery.data?.chat_egress;
  const embeddingEgress = aiStatusQuery.data?.embedding_egress;
  const isLocalOnly =
    (chatEgress === "local_loopback" || !chatEgress) &&
    (embeddingEgress === "local_loopback" || !embeddingEgress) &&
    Boolean(chatEgress || embeddingEgress);
  const protectionLabel = isLocalOnly
    ? "云端处理未启用"
    : pii?.enabled_for_cloud
      ? "个人信息保护已开启"
      : "个人信息保护未开启";

  return (
    <Card
      size="small"
      title="生效安全范围"
      extra={
        isLoading ? (
          <Spin size="small" />
        ) : isError ? (
          <Typography.Text type="secondary">加载失败</Typography.Text>
        ) : (
          <Typography.Text strong>{protectionLabel}</Typography.Text>
        )
      }
      data-testid="mcp-safety-scope-card"
    >
      {isLoading ? (
        <div className="flex justify-center py-5">
          <Spin />
        </div>
      ) : isError ? (
        <QueryErrorState
          error={error}
          onRetry={() => {
            void settingsQuery.refetch();
            void securityQuery.refetch();
          }}
          compact
          testId="mcp-safety-scope-error"
        />
      ) : (
        <div className="space-y-3">
          <Typography.Text data-testid="mcp-safety-processing">
            {isLocalOnly
              ? "模型处理：本机"
              : pii?.enabled_for_cloud
                ? `云端发送：${piiModeLabel(pii.mode)}`
                : "云端发送：保护未开启"}
          </Typography.Text>
          <div className="flex items-center justify-between">
            <Typography.Text strong>排除目录</Typography.Text>
            <Typography.Text data-testid="mcp-scope-excluded-count">
              {excludedPaths.length}
            </Typography.Text>
          </div>
          <div>
            {excludedPaths.length === 0 ? (
              <Typography.Text type="secondary" className="mt-1 block">
                未配置
              </Typography.Text>
            ) : (
              <List
                className="mt-1"
                size="small"
                dataSource={excludedPaths}
                renderItem={(entry) => (
                  <List.Item className="px-0! py-1!">
                    <Typography.Text
                      ellipsis={{ tooltip: entry.path_prefix }}
                      data-testid={`mcp-scope-excluded-${entry.source_root}-${entry.path_prefix}`}
                    >
                      {`${entry.source_root === "default" ? "主库" : `来源 ${entry.source_root}`} · ${entry.path_prefix}`}
                    </Typography.Text>
                  </List.Item>
                )}
              />
            )}
          </div>
          <Typography.Text type="secondary" className="block">
            隐私保护在「隐私保护」修改；全局排除目录在数据源侧栏修改。
          </Typography.Text>
        </div>
      )}
    </Card>
  );
}
