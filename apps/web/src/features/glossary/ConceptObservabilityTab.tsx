import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { formatLocalDateTime } from "@/lib/format-time";
import { queryKeys } from "@/lib/query-keys";
import type { ConceptDriftStatus } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Descriptions, Spin, Tag, Tooltip } from "antd";

export interface ConceptObservabilityTabProps {
  conceptId: string;
}

const DRIFT_LABEL: Record<ConceptDriftStatus, { text: string; color: string }> = {
  synced: { text: "来源同步正常", color: "green" },
  drifted: { text: "部分来源有改动", color: "orange" },
  missing: { text: "部分来源已缺失", color: "red" },
  no_source: { text: "无关联来源文档", color: "default" },
};

/**
 * 概念详情 Tab 7「数据观测」（ADR-090）：
 * 展示 `GET /api/concepts/:id/observability` 返回的真实聚合指标。
 */
export function ConceptObservabilityTab({ conceptId }: ConceptObservabilityTabProps) {
  const obsQuery = useQuery({
    queryKey: queryKeys.conceptObservability(conceptId),
    queryFn: () => apiClient.getConceptObservability(conceptId),
  });

  if (obsQuery.isLoading) {
    return (
      <div className="flex justify-center py-10">
        <Spin />
      </div>
    );
  }

  if (obsQuery.isError || !obsQuery.data) {
    return (
      <QueryErrorState error={obsQuery.error} onRetry={() => void obsQuery.refetch()} compact />
    );
  }

  const obs = obsQuery.data;
  const driftMeta = DRIFT_LABEL[obs.drift_status];

  return (
    <div className="pt-2" data-testid="concept-observability-tab">
      <Descriptions bordered column={2} size="small">
        <Descriptions.Item label="源漂移状态">
          <Tag color={driftMeta.color} data-testid="obs-drift-status">
            {driftMeta.text}
          </Tag>
        </Descriptions.Item>
        <Descriptions.Item label="漂移文档数">
          <span data-testid="obs-drifted-count">{obs.drifted_doc_count}</span>
        </Descriptions.Item>
        <Descriptions.Item label="PII 敏感标记">
          <Tag color={obs.pii_tagged ? "warning" : "default"}>
            {obs.pii_tagged ? "命中敏感信息" : "未命中"}
          </Tag>
        </Descriptions.Item>
        <Descriptions.Item label="MCP 开放状态">
          <Tooltip
            title={
              obs.mcp_accessible
                ? "该概念显式归属的全部知识域均已在「设置 → MCP」开放。"
                : "仅当概念显式归属非默认自定义知识域且所属域全部在「设置 → MCP」勾选开放时，才对 MCP 开放（仅靠标签匹配不自动开放）。"
            }
          >
            <Tag color={obs.mcp_accessible ? "blue" : "default"}>
              {obs.mcp_accessible ? "已对 MCP 开放" : "未开放"}
            </Tag>
          </Tooltip>
        </Descriptions.Item>
        <Descriptions.Item label="引用文档数">
          <span data-testid="obs-evidence-doc-count">{obs.evidence_doc_count}</span>
        </Descriptions.Item>
        <Descriptions.Item label="最近更新时间">
          {obs.updated_at ? formatLocalDateTime(obs.updated_at, { withSeconds: true }) : "未知"}
        </Descriptions.Item>
        <Descriptions.Item label="创建者">
          {obs.created_by_display ?? obs.created_by_user_id ?? "系统 / 未知"}
        </Descriptions.Item>
        <Descriptions.Item label="最近修改者">
          {obs.updated_by_display ?? obs.updated_by_user_id ?? "系统 / 未知"}
        </Descriptions.Item>
      </Descriptions>
    </div>
  );
}
