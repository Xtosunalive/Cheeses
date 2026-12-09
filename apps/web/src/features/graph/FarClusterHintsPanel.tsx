import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import type { FarClusterHintsResponse } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Button, Empty, Spin, Typography, theme } from "antd";

export interface FarClusterHintsPanelProps {
  /** 当前选中的远簇提示对（画布同时高亮两端）。 */
  farPair: { left: string; right: string } | null;
  /** 点击提示对：画布同时高亮两端（纯只读，不断言应连、不产出关系类型）。 */
  onSelectPair: (pair: { left: string; right: string }) => void;
  /** 注入数据（样稿闸门占位用）；缺省走 Query 自取，生产路径零感知。 */
  farHints?: FarClusterHintsResponse;
}

/**
 * 远簇弱连接只读提示面板（v3.1 M25 / ADR-104 / VAL-15，图谱工具区气泡内容）：
 * 懒加载（图谱视图挂载且有节点才拉）；「A ↔ B（N 跳）」纯只读呈现——文案严禁
 * 「应连接 / 建议建立关系」类断言、不产出关系类型；诚实四态齐全，数据为空显示
 * 真空态不带解释废话。
 */
export function FarClusterHintsPanel({
  farPair,
  onSelectPair,
  farHints,
}: FarClusterHintsPanelProps) {
  const { token } = theme.useToken();

  const farClusterQuery = useQuery({
    queryKey: ["assist-far-cluster-hints"],
    queryFn: () => apiClient.fetchFarClusterHints(),
    // 懒加载由宿主挂载时机承担（面板仅随气泡打开渲染）；样稿注入数据时跳过请求
    enabled: farHints === undefined,
  });

  const items = farHints?.items ?? farClusterQuery.data?.items ?? [];
  const isLoading = farHints === undefined && farClusterQuery.isLoading;
  const error = farHints === undefined ? farClusterQuery.error : null;

  return (
    <div className="max-h-[240px] w-[280px] overflow-y-auto" data-testid="graph-far-cluster-panel">
      {isLoading ? (
        <div className="flex justify-center py-6">
          <Spin />
        </div>
      ) : error ? (
        <QueryErrorState
          error={error}
          onRetry={() => void farClusterQuery.refetch()}
          compact
          testId="graph-far-cluster-error"
        />
      ) : items.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="暂无远簇提示"
          data-testid="graph-far-cluster-empty"
        />
      ) : (
        <div className="space-y-1">
          {items.map((hint) => {
            const active =
              farPair?.left === hint.left_concept_id && farPair?.right === hint.right_concept_id;
            return (
              <Button
                key={`${hint.left_concept_id}|${hint.right_concept_id}`}
                type="text"
                size="small"
                className="w-full justify-between!"
                onClick={() =>
                  onSelectPair({ left: hint.left_concept_id, right: hint.right_concept_id })
                }
                data-testid={`graph-far-cluster-pair-${hint.left_concept_id}-${hint.right_concept_id}`}
              >
                <span
                  className="truncate"
                  style={{ color: active ? token.colorPrimary : undefined }}
                >
                  {hint.left_name} ↔ {hint.right_name}
                </span>
                <Typography.Text type="secondary" className="tabular-nums">
                  {hint.shortest_path_hops} 跳
                </Typography.Text>
              </Button>
            );
          })}
        </div>
      )}
    </div>
  );
}
