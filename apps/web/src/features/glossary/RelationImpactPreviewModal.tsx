import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import {
  type HopCount,
  type ImpactNode,
  type RelationImpactPreviewResponse,
  type RepointedRelation,
  relationTypeDisplayName,
} from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Button, Empty, Modal, Segmented, Spin, Timeline, Typography, theme } from "antd";
import { ArrowRight } from "lucide-react";
import { useMemo, useState } from "react";

/** 影响预览入口前沿（v3.2 #67）：合并前沿与建图建议前沿的关系区块文案语义不同。 */
type RelationImpactPreviewEntry = "merge" | "suggestion";

export interface RelationImpactPreviewTarget {
  source_id: string;
  source_name: string;
  target_id: string;
  target_name: string;
  /** 已确认边只读 BFS 不消费关系类型语义；调用方按契约必填传入。 */
  relation_type: string;
  /** 调用方按所在前沿必填传入：去重合并前沿 `merge`、建图建议前沿 `suggestion`。 */
  entry: RelationImpactPreviewEntry;
}

const HOP_LABELS: Record<number, string> = { 1: "第 1 跳", 2: "第 2 跳", 3: "第 3 跳" };

/**
 * 重指关系区块标题按入口前沿区分（v3.2 #67）：合并前沿重指既有关系；
 * 建图建议前沿采纳的是拟定新边，既有关系仅周边参考，不面向合并。
 */
const REPOINTED_SECTION_LABELS: Record<RelationImpactPreviewEntry, string> = {
  merge: "将被重指的关系",
  suggestion: "周边既有关系（供参考）",
};

/** 摘要行用短标签（同一数据两个口径：合并 = 重指关系，建图建议 = 周边既有关系）。 */
const REPOINTED_SUMMARY_LABELS: Record<RelationImpactPreviewEntry, string> = {
  merge: "重指关系",
  suggestion: "周边既有关系",
};

/** 重指关系行（树叶子）：源 —类型→ 目标，中文名间以 lucide 箭头衔接（.lucide 单源尺寸）。 */
function RepointedRelationRow({ rel }: { rel: RepointedRelation }) {
  return (
    <span className="inline-flex items-center gap-1">
      <Typography.Text>{rel.source_name}</Typography.Text>
      <ArrowRight aria-hidden="true" />
      <Typography.Text type="secondary">
        {relationTypeDisplayName(rel.relation_type)}
      </Typography.Text>
      <ArrowRight aria-hidden="true" />
      <Typography.Text>{rel.target_name}</Typography.Text>
    </span>
  );
}

/**
 * 预览正文（纯展示，v3.1 返工轮 2 样稿定稿：antd Timeline 轴形态）。
 * 数据经 props 注入——生产路径由 RelationImpactPreviewBody 接 Query 传入。
 */
function RelationImpactPreviewContent({
  target,
  maxHops,
  onMaxHopsChange,
  loading,
  error,
  onRetry,
  data,
}: {
  target: RelationImpactPreviewTarget;
  maxHops: 2 | 3;
  onMaxHopsChange: (hops: 2 | 3) => void;
  loading: boolean;
  error: unknown | null;
  onRetry: () => void;
  data: RelationImpactPreviewResponse | undefined;
}) {
  const { token } = theme.useToken();
  const repointedLabel = REPOINTED_SECTION_LABELS[target.entry];
  const repointedSummaryLabel = REPOINTED_SUMMARY_LABELS[target.entry];

  const nodesByHop = useMemo(() => {
    const groups = new Map<number, ImpactNode[]>();
    for (const node of data?.affected_nodes ?? []) {
      const bucket = groups.get(node.hop) ?? [];
      bucket.push(node);
      groups.set(node.hop, bucket);
    }
    return groups;
  }, [data]);

  const hopCounts = useMemo(() => {
    const map = new Map<number, number>();
    for (const item of (data?.hop_distribution ?? []) as HopCount[]) {
      map.set(item.hop, item.count);
    }
    return map;
  }, [data]);

  const repointed = data?.repointed_relations ?? [];
  const affectedTotal = data?.affected_nodes.length ?? 0;
  // 深度口径与当前预览跳数一致（选 2 跳时不预告 3 跳的深度）
  const deepestHop = [1, 2, 3].slice(0, maxHops).reduce((max, hop) => {
    const bucket = nodesByHop.get(hop) ?? [];
    return bucket.length > 0 ? Math.max(max, hop) : max;
  }, 0);

  const timelineItems = useMemo(() => {
    const items: { key: string; children: React.ReactNode }[] = [];
    for (const hop of [1, 2, 3].slice(0, maxHops)) {
      const bucket = nodesByHop.get(hop) ?? [];
      if (bucket.length === 0) continue;
      items.push({
        key: `hop-${hop}`,
        children: (
          <div className="space-y-1" data-testid={`impact-hop-group-${hop}`}>
            <div className="flex items-center gap-1.5">
              <Typography.Text strong>{HOP_LABELS[hop]}</Typography.Text>
              <Typography.Text type="secondary" className="tabular-nums">
                {bucket.length}
              </Typography.Text>
            </div>
            {bucket.map((node) => (
              <Typography.Text key={node.concept_id} className="block!">
                {node.name}
              </Typography.Text>
            ))}
          </div>
        ),
      });
    }
    if (repointed.length > 0) {
      items.push({
        key: "repointed",
        children: (
          <div className="space-y-1" data-testid="impact-repointed-list">
            <div className="flex items-center gap-1.5">
              <Typography.Text strong>{repointedLabel}</Typography.Text>
              <Typography.Text type="secondary" className="tabular-nums">
                {repointed.length}
              </Typography.Text>
            </div>
            {repointed.map((rel) => (
              <div key={`${rel.source_id}|${rel.target_id}|${rel.relation_type}`}>
                <RepointedRelationRow rel={rel} />
              </div>
            ))}
          </div>
        ),
      });
    }
    return items;
  }, [maxHops, nodesByHop, repointed, repointedLabel]);

  return (
    <div className="space-y-3" data-testid="relation-impact-preview-modal">
      <div className="flex items-center justify-between gap-2">
        {affectedTotal > 0 || repointed.length > 0 ? (
          <Typography.Text type="secondary">
            采纳 {target.source_name} ⇢ {target.target_name} 后：受影响概念 {affectedTotal}、
            {repointedSummaryLabel} {repointed.length}
            {deepestHop > 0 ? `、最深 ${deepestHop} 跳` : ""}
          </Typography.Text>
        ) : (
          <span />
        )}
        <Segmented<2 | 3>
          size="small"
          value={maxHops}
          onChange={onMaxHopsChange}
          options={[
            { label: "2 跳", value: 2 },
            { label: "3 跳", value: 3 },
          ]}
          aria-label="预览跳数"
          data-testid="impact-preview-hops-switch"
        />
      </div>
      {loading ? (
        <div className="flex justify-center py-8">
          <Spin />
        </div>
      ) : error ? (
        <QueryErrorState error={error} onRetry={onRetry} compact testId="impact-preview-error" />
      ) : data ? (
        <>
          {data.truncated ? (
            <Typography.Text type="warning">已超出跳数上限，仅展示前 {maxHops} 跳</Typography.Text>
          ) : null}
          {affectedTotal === 0 && repointed.length === 0 ? (
            <Empty
              description="该前沿暂不影响其他概念"
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              data-testid="impact-preview-empty"
            />
          ) : (
            <div className="pt-1" data-testid="impact-preview-timeline">
              <Timeline items={timelineItems} />
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}

/**
 * 弹窗体（仅 open 时挂载）：queryKey 随目标与跳数，挂载即拉取；卸载 + gcTime 0 即弃缓存。
 * 关闭/取消零残留由构造保证——重开是全新挂载，重新拉取、跳数选择复位。
 */
function RelationImpactPreviewBody({ target }: { target: RelationImpactPreviewTarget }) {
  const [maxHops, setMaxHops] = useState<2 | 3>(2);

  const impactQuery = useQuery({
    queryKey: [
      "assist-relation-impact-preview",
      target.source_id,
      target.target_id,
      target.relation_type,
      maxHops,
    ],
    queryFn: () =>
      apiClient.previewRelationImpact({
        source_id: target.source_id,
        target_id: target.target_id,
        relation_type: target.relation_type,
        max_hops: maxHops,
      }),
    // 关闭即丢弃缓存：重开必重新拉取（取消零残留）
    gcTime: 0,
  });

  return (
    <RelationImpactPreviewContent
      target={target}
      maxHops={maxHops}
      onMaxHopsChange={setMaxHops}
      loading={impactQuery.isLoading}
      error={impactQuery.isError ? impactQuery.error : null}
      onRetry={() => void impactQuery.refetch()}
      data={impactQuery.data}
    />
  );
}

/**
 * 多跳影响预览弹窗（v3.1 M25 / ADR-104 / VAL-15）：沿已确认边做 2–3 跳只读传播分析。
 * 预览阶段 0 写副作用、关闭/取消零残留（不发任何写请求、不落任何本地状态、重开重新拉取）；
 * 超过跳数上限时服务端截断并置 truncated，界面注明「仅展示前 N 跳」。
 */
export function RelationImpactPreviewModal({
  open,
  onClose,
  target,
}: {
  open: boolean;
  onClose: () => void;
  target: RelationImpactPreviewTarget | null;
}) {
  return (
    <Modal
      open={open}
      onCancel={onClose}
      title="影响预览"
      width={640}
      destroyOnHidden
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button onClick={onClose} data-testid="btn-cancel-impact-preview">
            取消
          </Button>
        </div>
      }
    >
      {open && target ? <RelationImpactPreviewBody target={target} /> : null}
    </Modal>
  );
}
