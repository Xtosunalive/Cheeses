import type { McpConnectionInfoResponse } from "@cheeses/shared";
import { Card, Typography, theme } from "antd";

export interface McpScopeCardProps {
  info: McpConnectionInfoResponse;
}

/**
 * 设置 → MCP →「开放范围」卡（ADR-064 一卡一类）：
 * 开放知识域数与开放已确认概念数；双计数为 0 时给出真空引导（是「数据为零」而非「无数据」）。
 */
export function McpScopeCard({ info }: McpScopeCardProps) {
  const { token } = theme.useToken();
  const isEmptyScope = info.authorized_domains_count === 0 && info.authorized_concepts_count === 0;

  return (
    <Card size="small" title="开放范围" data-testid="mcp-scope-card">
      <div className="space-y-3">
        {/* ADR-066：计数用与全站一致的 14px 文字层级（不用 Statistic 大数字风格） */}
        <div className="space-y-2" data-testid="mcp-overview-stats">
          <div className="flex items-center justify-between gap-4">
            <Typography.Text type="secondary">开放知识域</Typography.Text>
            <Typography.Text className="tabular-nums" data-testid="mcp-domains-count">
              {info.authorized_domains_count} 个
            </Typography.Text>
          </div>
          <div
            className="flex items-center justify-between gap-4 pt-2"
            style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
          >
            <Typography.Text type="secondary">开放已确认概念</Typography.Text>
            <Typography.Text className="tabular-nums" data-testid="mcp-concepts-count">
              {info.authorized_concepts_count} 个
            </Typography.Text>
          </div>
        </div>
        {isEmptyScope ? (
          <Typography.Text type="secondary" className="block" data-testid="mcp-empty-scope">
            开放范围为空，客户端可连接但检索不到概念，可在知识域页调整授权。
          </Typography.Text>
        ) : null}
      </div>
    </Card>
  );
}
