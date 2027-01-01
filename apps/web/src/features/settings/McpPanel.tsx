import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { useQuery } from "@tanstack/react-query";
import { Card, Spin, Tabs } from "antd";
import { McpAuditLogsCard } from "./McpAuditLogsCard";
import { McpPassageExposureCard } from "./McpPassageExposureCard";
import { type McpOpenPassageTarget, McpPreviewQueryCard } from "./McpPreviewQueryCard";
import { McpQuickConnectCard } from "./McpQuickConnectCard";
import { McpSafetyScopeCard } from "./McpSafetyScopeCard";
import { McpScopeCard } from "./McpScopeCard";
import { McpTokensCard } from "./McpTokensCard";
import { McpToolsCard } from "./McpToolsCard";
import type { McpReturnSnapshot } from "./mcp-return-state-pure";

export interface McpPanelProps {
  onOpenPassageDocument?: (target: McpOpenPassageTarget) => void;
  focusedPassageId?: string | null;
  pendingReturnSnapshot?: McpReturnSnapshot | null;
  onReturnConsumed?: () => void;
}

/**
 * 设置 → MCP（ADR-056 单职责独立子页，v3.15 收敛为四个用途分区）：
 * 授权范围 → 客户端 → 检索测试 → 运行与工具：
 * - 开放范围（McpScopeCard）：Checkbox 多选清单勾选开放的非默认自定义知识域；
 * - 开放给外部助手的目录（McpPassageExposureCard）：目录树白名单与总开关；
 * - 命名令牌（McpTokensCard）：多命名令牌签发、一次性明文弹窗与逐行独立吊销；
 * - 快速接入（McpQuickConnectCard，v3.11 W3）：纯只读 Claude Code CLI / 通用 JSON / 下载 `.mcp.json` 与折叠 Stdio 命令；
 * - 检索测试（McpPreviewQueryCard，v3.11 W3）：退役合并旧 McpCheckCard，支持「片段 / 概念」双模式测试；
 * - 最近调用记录（McpAuditLogsCard，v3.11 W3）：复用既有 `GET /api/audit/logs?category=mcp_query&limit=50`；
 * - 只读工具（McpToolsCard）：10 只读工具中文短名清单（默认折叠）。
 */
export function McpPanel({
  onOpenPassageDocument,
  focusedPassageId,
  pendingReturnSnapshot,
  onReturnConsumed,
}: McpPanelProps = {}) {
  const infoQuery = useQuery({
    queryKey: queryKeys.mcpConnectionInfo,
    queryFn: apiClient.getConnectionInfo,
  });

  if (infoQuery.isPending) {
    return (
      <div className="flex flex-col gap-4" data-testid="settings-mcp-panel">
        <Card size="small" data-testid="mcp-scope-card">
          <div className="flex justify-center py-6">
            <Spin />
          </div>
        </Card>
      </div>
    );
  }

  if (infoQuery.isError) {
    return (
      <div className="flex flex-col gap-4" data-testid="settings-mcp-panel">
        <Card size="small" data-testid="mcp-scope-card">
          <QueryErrorState
            error={infoQuery.error}
            onRetry={() => void infoQuery.refetch()}
            compact
            testId="mcp-connection-error"
          />
        </Card>
      </div>
    );
  }

  const info = infoQuery.data;

  return (
    <Tabs
      className="h-full"
      defaultActiveKey="authorization"
      data-testid="settings-mcp-panel"
      items={[
        {
          key: "authorization",
          label: "授权范围",
          forceRender: true,
          children: (
            <div className="flex flex-col gap-4">
              <McpScopeCard info={info} />
              <McpSafetyScopeCard />
              <McpPassageExposureCard />
            </div>
          ),
        },
        {
          key: "clients",
          label: "客户端",
          forceRender: true,
          children: (
            <div className="flex flex-col gap-4">
              <McpTokensCard />
              <McpQuickConnectCard info={info} />
            </div>
          ),
        },
        {
          key: "query-test",
          label: "检索测试",
          forceRender: true,
          children: (
            <McpPreviewQueryCard
              onOpenPassageDocument={onOpenPassageDocument}
              focusedPassageId={focusedPassageId}
              pendingReturnSnapshot={pendingReturnSnapshot}
              onReturnConsumed={onReturnConsumed}
            />
          ),
        },
        {
          key: "runtime",
          label: "运行与工具",
          forceRender: true,
          children: (
            <div className="flex flex-col gap-4">
              <McpAuditLogsCard />
              <McpToolsCard tools={info.tools} />
            </div>
          ),
        },
      ]}
    />
  );
}
