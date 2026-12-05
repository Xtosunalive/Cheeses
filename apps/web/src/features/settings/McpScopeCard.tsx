import type { McpConnectionInfoResponse } from "@cheeses/shared";
import { Card, Space, Statistic, Typography } from "antd";

export interface McpScopeCardProps {
  info: McpConnectionInfoResponse;
}

/**
 * 设置 → MCP →「开放范围」卡（ADR-064 一卡一类）：
 * 开放知识域数与开放已确认概念数；双计数为 0 时给出真空引导（是「数据为零」而非「无数据」）。
 */
export function McpScopeCard({ info }: McpScopeCardProps) {
  const isEmptyScope = info.authorized_domains_count === 0 && info.authorized_concepts_count === 0;

  return (
    <Card size="small" title="开放范围" data-testid="mcp-scope-card">
      <div className="space-y-3">
        <Space size={40} wrap data-testid="mcp-overview-stats">
          <Statistic
            title="开放知识域"
            value={info.authorized_domains_count}
            suffix="个"
            data-testid="mcp-domains-count"
          />
          <Statistic
            title="开放已确认概念"
            value={info.authorized_concepts_count}
            suffix="个"
            data-testid="mcp-concepts-count"
          />
        </Space>
        {isEmptyScope ? (
          <Typography.Text type="secondary" className="block" data-testid="mcp-empty-scope">
            开放范围为空，客户端可连接但检索不到概念，可在知识域页调整授权。
          </Typography.Text>
        ) : null}
      </div>
    </Card>
  );
}
