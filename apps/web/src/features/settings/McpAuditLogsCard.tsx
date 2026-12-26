import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { formatLocalTime } from "@/lib/format-time";
import { queryKeys } from "@/lib/query-keys";
import { useQuery } from "@tanstack/react-query";
import { Button, Card, Empty, List, Spin, Tag, Typography, theme } from "antd";
import { RefreshCw } from "lucide-react";
import { useMemo } from "react";
import { type McpAuditVisualStatus, parseMcpAuditRow } from "./mcp-audit-parse-pure";

const AUDIT_QUERY_PARAMS = { category: "mcp_query" as const, limit: 50 };

/**
 * 设置 → MCP →「最近调用记录」卡（v3.11 W3 / ADR-134）：
 * 直接复用既有 `GET /api/audit/logs?category=mcp_query&limit=50`（零新增后端路由），
 * 展示最近 50 条只读 MCP 调用记录（工具名、令牌标识、状态点、耗时与时间），诚实四态。
 */
export function McpAuditLogsCard() {
  const { token } = theme.useToken();
  const auditQuery = useQuery({
    queryKey: queryKeys.auditLogs(AUDIT_QUERY_PARAMS),
    queryFn: () => apiClient.getAuditLogs(AUDIT_QUERY_PARAMS),
    staleTime: 10_000,
  });

  const rows = useMemo(
    () => (auditQuery.data?.items ?? []).map(parseMcpAuditRow),
    [auditQuery.data?.items],
  );

  const statusColor = (status: McpAuditVisualStatus): string => {
    if (status === "ok") return token.colorSuccess;
    if (status === "blocked") return token.colorWarning;
    return token.colorError;
  };

  return (
    <Card
      size="small"
      title="最近调用记录"
      extra={
        <Button
          type="text"
          size="small"
          icon={<RefreshCw aria-hidden="true" />}
          loading={auditQuery.isFetching}
          onClick={() => void auditQuery.refetch()}
          aria-label="刷新调用记录"
          data-testid="btn-mcp-audit-refresh"
        >
          刷新
        </Button>
      }
      data-testid="mcp-audit-logs-card"
    >
      {auditQuery.isPending ? (
        <div className="flex justify-center py-6" data-testid="mcp-audit-loading">
          <Spin />
        </div>
      ) : auditQuery.isError ? (
        <QueryErrorState
          error={auditQuery.error}
          onRetry={() => void auditQuery.refetch()}
          compact
          testId="mcp-audit-error"
        />
      ) : rows.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="暂无 MCP 调用记录"
          data-testid="mcp-audit-empty"
        />
      ) : (
        <List
          size="small"
          split
          rowKey="id"
          dataSource={rows}
          data-testid="mcp-audit-list"
          renderItem={(row) => (
            <List.Item className="px-0! py-2!" data-testid="mcp-audit-row">
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ background: statusColor(row.status) }}
                    />
                    <Typography.Text strong className="truncate">
                      {row.operationLabel}
                    </Typography.Text>
                    <Tag style={{ marginInlineEnd: 0 }}>{row.tokenLabel}</Tag>
                    <Typography.Text type="secondary" className="micro">
                      {row.statusLabel}
                    </Typography.Text>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <Typography.Text type="secondary" className="micro tabular-nums">
                      {row.durationLabel}
                    </Typography.Text>
                    <Typography.Text type="secondary" className="micro tabular-nums">
                      {formatLocalTime(row.createdAt)}
                    </Typography.Text>
                  </div>
                </div>
                <Typography.Paragraph
                  className="mb-0! micro"
                  type="secondary"
                  ellipsis={{ tooltip: { title: row.summaryText } }}
                >
                  {row.summaryText}
                </Typography.Paragraph>
              </div>
            </List.Item>
          )}
        />
      )}
    </Card>
  );
}
