import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { ConceptDetailResponse } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Button, Spin, Tag, Typography, theme } from "antd";
import { Network } from "lucide-react";
import { RelationsSection } from "./CertifiedDetailSections";
import { DetailSectionLabel } from "./ConceptDetailReadSections";
import { PendingRelationsSection } from "./PendingRelationsSection";

export interface ConceptGraphTabProps {
  data: ConceptDetailResponse;
  disabled: boolean;
  deleteRelationPending: boolean;
  onOpenConcept: (conceptId: string) => void;
  onOpenPendingConcept: (pendingKey: string) => void;
  onOpenInGraph: (conceptId: string) => void;
  onDeleteRelation: (relationId: string) => void;
  onOpenCreateRelation: () => void;
}

/**
 * 概念详情 Tab 4「关系图谱」（ADR-090）：
 * 1–2 跳局部图谱预览 + 显式关联与 AI 待确认候选关系审阅。
 */
export function ConceptGraphTab({
  data,
  disabled,
  deleteRelationPending,
  onOpenConcept,
  onOpenPendingConcept,
  onOpenInGraph,
  onDeleteRelation,
  onOpenCreateRelation,
}: ConceptGraphTabProps) {
  const { token } = theme.useToken();
  const graphQuery = useQuery({
    queryKey: queryKeys.graph({ center_id: data.concept.id }),
    queryFn: () => apiClient.getGraph({ center_id: data.concept.id }),
  });

  const nodes = graphQuery.data?.nodes ?? [];
  const edges = graphQuery.data?.edges ?? [];
  const neighborNodes = nodes.filter((n) => n.id !== data.concept.id);

  return (
    <div className="space-y-6" data-testid="concept-graph-tab">
      <section className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <DetailSectionLabel
            label="局部关系网络"
            // v3.2 #74：计数展示去中点分隔（与全站「标签 + 裸数字」惯例一致，斜杠衔接）
            meta={graphQuery.data ? `节点 ${nodes.length} / 边 ${edges.length}` : undefined}
          />
          {!disabled ? (
            <Button
              size="small"
              icon={<Network />}
              onClick={() => onOpenInGraph(data.concept.id)}
              data-testid="btn-tab-open-full-graph"
            >
              在图谱中聚焦
            </Button>
          ) : null}
        </div>

        {graphQuery.isLoading ? (
          <div className="flex justify-center py-6">
            <Spin size="small" />
          </div>
        ) : graphQuery.isError ? (
          <QueryErrorState
            error={graphQuery.error}
            onRetry={() => void graphQuery.refetch()}
            compact
          />
        ) : neighborNodes.length === 0 ? (
          <Typography.Text type="secondary">暂无相邻概念节点</Typography.Text>
        ) : (
          <div
            className="flex flex-wrap gap-2 rounded-lg p-3"
            style={{ border: `1px solid ${token.colorBorderSecondary}` }}
          >
            {neighborNodes.map((node) => (
              <Tag key={node.id} className="cursor-pointer" onClick={() => onOpenConcept(node.id)}>
                {node.name}
              </Tag>
            ))}
          </div>
        )}
      </section>

      <RelationsSection
        relations={data.relations}
        disabled={disabled}
        deletePending={deleteRelationPending}
        onOpenConcept={onOpenConcept}
        onDeleteRelation={onDeleteRelation}
        onOpenCreateRelation={onOpenCreateRelation}
      />

      <PendingRelationsSection
        pendingRelations={data.pending_relations ?? []}
        onOpenPending={onOpenPendingConcept}
        onOpenConcept={onOpenConcept}
      />
    </div>
  );
}
