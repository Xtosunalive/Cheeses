import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { useQuery } from "@tanstack/react-query";
import { Card, Spin, Tabs } from "antd";
import { useMemo, useState } from "react";
import { McpAuditLogsCard } from "./McpAuditLogsCard";
import { McpPassageExposureCard } from "./McpPassageExposureCard";
import { type McpOpenPassageTarget, McpPreviewQueryCard } from "./McpPreviewQueryCard";
import { McpQuickConnectCard } from "./McpQuickConnectCard";
import { McpSafetyScopeCard } from "./McpSafetyScopeCard";
import { McpScopeCard } from "./McpScopeCard";
import { McpStepIndicatorBar, type McpStepItem } from "./McpStepIndicatorBar";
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
 * 设置 → MCP（v3.16 收敛为「快速接入」+「高级与运行」双页签）：
 * - 快速接入：3 步状态条 → 1. 选择开放目录 → 2. 生成访问令牌 → 3. 测试查询效果；
 * - 高级与运行：概念分组开放范围、隐私与安全边界、常规接入模板、最近调用记录、只读工具。
 */
export function McpPanel({
  onOpenPassageDocument,
  focusedPassageId,
  pendingReturnSnapshot,
  onReturnConsumed,
}: McpPanelProps = {}) {
  const [hasTested, setHasTested] = useState(false);

  const infoQuery = useQuery({
    queryKey: queryKeys.mcpConnectionInfo,
    queryFn: apiClient.getConnectionInfo,
  });
  const policyQuery = useQuery({
    queryKey: queryKeys.accessPolicy,
    queryFn: apiClient.getAccessPolicy,
  });
  const tokensQuery = useQuery({
    queryKey: queryKeys.mcpTokens,
    queryFn: apiClient.listTokens,
  });

  const exposure = policyQuery.data?.access_policy?.passage_exposure;
  const allowedDirPrefixes = exposure?.allowed_dir_prefixes ?? [];
  const dirStepDone = Boolean(exposure?.enabled && allowedDirPrefixes.length > 0);

  const tokenStepDone = useMemo(() => {
    const tokens = tokensQuery.data?.tokens ?? [];
    const now = Date.now();
    return tokens.some((item) => {
      if (item.status !== "active") return false;
      if (!item.expires_at) return true;
      const parsed = Date.parse(item.expires_at);
      return !Number.isNaN(parsed) && parsed > now;
    });
  }, [tokensQuery.data?.tokens]);

  const openScopeSummary = dirStepDone
    ? `可访问目录：${allowedDirPrefixes.join("、")}（只读）`
    : "尚未开放任何目录（请先在步骤 1 勾选并保存）";

  const steps: McpStepItem[] = [
    { num: 1, title: "选择开放目录", done: dirStepDone },
    { num: 2, title: "生成访问令牌", done: tokenStepDone },
    { num: 3, title: "测试查询效果", done: hasTested },
  ];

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
      defaultActiveKey="quick-start"
      data-testid="settings-mcp-panel"
      items={[
        {
          key: "quick-start",
          label: "快速接入",
          children: (
            <div className="flex flex-col gap-4">
              <McpStepIndicatorBar steps={steps} />
              <McpPassageExposureCard title="1. 选择开放目录" />
              <McpTokensCard
                title="2. 生成访问令牌"
                info={info}
                openScopeSummary={openScopeSummary}
              />
              <McpPreviewQueryCard
                title="3. 测试查询效果"
                onTestCompleted={() => setHasTested(true)}
                onOpenPassageDocument={onOpenPassageDocument}
                focusedPassageId={focusedPassageId}
                pendingReturnSnapshot={pendingReturnSnapshot}
                onReturnConsumed={onReturnConsumed}
              />
            </div>
          ),
        },
        {
          key: "advanced",
          label: "高级与运行",
          forceRender: true,
          children: (
            <div className="flex flex-col gap-4">
              <McpScopeCard info={info} />
              <McpSafetyScopeCard />
              <McpQuickConnectCard info={info} />
              <McpAuditLogsCard />
              <McpToolsCard tools={info.tools} />
            </div>
          ),
        },
      ]}
    />
  );
}
