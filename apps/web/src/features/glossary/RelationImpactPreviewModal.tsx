import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { relationTypeDisplayName } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Button, Empty, Modal, Segmented, Spin, Typography, theme } from "antd";
import { useMemo, useState } from "react";

export interface RelationImpactPreviewTarget {
  source_id: string;
  source_name: string;
  target_id: string;
  target_name: string;
  /** 已确认边只读 BFS 不消费关系类型语义；调用方按契约必填传入。 */
  relation_type: string;
}

export interface RelationImpactPreviewModalProps {
  open: boolean;
  onClose: () => void;
  target: RelationImpactPreviewTarget | null;
}

const HOP_LABELS: Record<number, string> = { 1: "第 1 跳", 2: "第 2 跳", 3: "第 3 跳" };

/**
 * 弹窗体（仅 open 时挂载）：queryKey 随目标与跳数，挂载即拉取；卸载 + gcTime 0 即弃缓存。
 * 关闭/取消零残留由构造保证——重开是全新挂载，重新拉取、跳数选择复位。
 */
function RelationImpactPreviewBody({ target }: { target: RelationImpactPreviewTarget }) {
  const { token } = theme.useToken();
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

  const nodesByHop = useMemo(() => {
    const groups = new Map<number, { concept_id: string; name: string }[]>();
    for (const node of impactQuery.data?.affected_nodes ?? []) {
      const bucket = groups.get(node.hop) ?? [];
      bucket.push({ concept_id: node.concept_id, name: node.name });
      groups.set(node.hop, bucket);
    }
    return groups;
  }, [impactQuery.data]);

  const hopCounts = useMemo(() => {
    const map = new Map<number, number>();
    for (const item of impactQuery.data?.hop_distribution ?? []) {
      map.set(item.hop, item.count);
    }
    return map;
  }, [impactQuery.data]);

  const affectedTotal = impactQuery.data?.affected_nodes.length ?? 0;
  const truncated = impactQuery.data?.truncated === true;
  const repointed = impactQuery.data?.repointed_relations ?? [];

  return (
    <div className="space-y-3" data-testid="relation-impact-preview-modal">
      <Typography.Text type="secondary">
        沿已确认关系链查看 {target.source_name} 与 {target.target_name} 采纳后的传播范围
      </Typography.Text>
      <Segmented<2 | 3>
        size="small"
        value={maxHops}
        onChange={setMaxHops}
        options={[
          { label: "2 跳", value: 2 },
          { label: "3 跳", value: 3 },
        ]}
        aria-label="预览跳数"
        data-testid="impact-preview-hops-switch"
      />
      {impactQuery.isLoading ? (
        <div className="flex justify-center py-8">
          <Spin />
        </div>
      ) : impactQuery.isError ? (
        <QueryErrorState
          error={impactQuery.error}
          onRetry={() => void impactQuery.refetch()}
          compact
          testId="impact-preview-error"
        />
      ) : impactQuery.data ? (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <Typography.Text type="secondary">受影响概念 {affectedTotal}</Typography.Text>
            {[1, 2, 3].slice(0, maxHops).map((hop) =>
              hopCounts.has(hop) ? (
                <Typography.Text key={hop} type="secondary" className="tabular-nums">
                  {HOP_LABELS[hop]} {hopCounts.get(hop) ?? 0}
                </Typography.Text>
              ) : null,
            )}
          </div>
          {truncated ? (
            <Typography.Text type="warning">已超出跳数上限，仅展示前 {maxHops} 跳</Typography.Text>
          ) : null}
          {affectedTotal === 0 && repointed.length === 0 ? (
            <Empty
              description="该前沿暂不影响其他概念"
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              data-testid="impact-preview-empty"
            />
          ) : (
            <>
              {[1, 2, 3].slice(0, maxHops).map((hop) => {
                const bucket = nodesByHop.get(hop) ?? [];
                if (bucket.length === 0) return null;
                return (
                  <div key={hop} className="space-y-1" data-testid={`impact-hop-group-${hop}`}>
                    <Typography.Text type="secondary">{HOP_LABELS[hop]}</Typography.Text>
                    <div className="flex flex-wrap gap-1.5">
                      {bucket.map((node) => (
                        <Typography.Text
                          key={node.concept_id}
                          className="rounded px-1.5 py-px"
                          style={{
                            background: token.colorFillQuaternary,
                            color: token.colorText,
                          }}
                        >
                          {node.name}
                        </Typography.Text>
                      ))}
                    </div>
                  </div>
                );
              })}
              {repointed.length > 0 ? (
                <div className="space-y-1" data-testid="impact-repointed-list">
                  <Typography.Text type="secondary">采纳后将重新指向的既有关系</Typography.Text>
                  {repointed.map((rel) => (
                    <div
                      key={`${rel.source_id}|${rel.target_id}|${rel.relation_type}`}
                      className="flex flex-wrap items-center gap-1.5"
                    >
                      <Typography.Text>{rel.source_name}</Typography.Text>
                      <span aria-hidden="true" style={{ color: token.colorTextQuaternary }}>
                        —
                      </span>
                      <Typography.Text type="secondary">
                        {relationTypeDisplayName(rel.relation_type)}
                      </Typography.Text>
                      <span aria-hidden="true" style={{ color: token.colorTextQuaternary }}>
                        —
                      </span>
                      <Typography.Text>{rel.target_name}</Typography.Text>
                    </div>
                  ))}
                </div>
              ) : null}
            </>
          )}
        </>
      ) : null}
    </div>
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
}: RelationImpactPreviewModalProps) {
  return (
    <Modal
      open={open}
      onCancel={onClose}
      title="多跳影响预览"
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
