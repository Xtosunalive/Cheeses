import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { useQuery } from "@tanstack/react-query";
import { Card, Empty, Spin, Typography, theme } from "antd";
import { useMemo, useState } from "react";
import { ConceptFilterCapsule } from "./ConceptFilterCapsule";
import { PendingGroupList } from "./PendingGroupList";
import { CentralPendingRelationsPanel } from "./PendingRelationsSection";
import { SynonymClusterGroups, collectClusterPendingKeys } from "./SynonymClusterGroups";

export interface PendingTriageViewProps {
  onOpenPending: (pendingKey: string) => void;
  onOpenConcept: (conceptId: string) => void;
  /** 初始搜索词（来自 URL `q`）。 */
  initialQuery?: string;
  /** 搜索词回写（宿主负责写入 URL）。 */
  onSearchChange?: (q: string) => void;
}

/**
 * 「待我处理」候选专属视图（v2.0 `M17` 增补，`ADR-095` ③ / 契约 07 §4.1）：
 * 只呈现当前用户可见的待确认候选——标题 + 总数 + 搜索框，不带状态页签 / 分组视角 /
 * 标签筛选 / 新建入口；内容依次为同义归并建议、待确认关系、候选分组
 * （每个分组头带本组全选与批量操作，选择按组隔离）。
 */
export function PendingTriageView({
  onOpenPending,
  onOpenConcept,
  initialQuery,
  onSearchChange,
}: PendingTriageViewProps) {
  const { token } = theme.useToken();
  const [searchText, setSearchText] = useState(initialQuery ?? "");
  const trimmedQuery = searchText.trim();

  const queryParams = { status: "pending" as const, ...(trimmedQuery ? { q: trimmedQuery } : {}) };
  const listQuery = useQuery({
    queryKey: queryKeys.concepts(queryParams),
    queryFn: () => apiClient.listConcepts(queryParams),
  });

  const clusters = listQuery.data?.clusters ?? [];
  const items = listQuery.data?.items ?? [];
  const groups = listQuery.data?.groups ?? [];
  const pendingTotal = listQuery.data?.counts.pending ?? 0;
  const excludedPendingKeys = useMemo(() => collectClusterPendingKeys(clusters), [clusters]);

  const changeSearchText = (next: string) => {
    setSearchText(next);
    onSearchChange?.(next);
  };

  const openCard = (card: (typeof items)[number]) => {
    if (card.certification === "pending") {
      onOpenPending(card.pending_key ?? card.id);
    } else {
      onOpenConcept(card.id);
    }
  };

  const isEmpty = items.length === 0 && clusters.length === 0;

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      style={{ background: token.colorBgContainer }}
      data-testid="pending-triage-view"
    >
      <div
        className="shrink-0 px-6 pt-4"
        style={{
          background: token.colorBgContainer,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <div className="mx-auto max-w-[960px] space-y-3">
          <div className="flex items-baseline gap-2" data-testid="pending-triage-title">
            <Typography.Title level={3} className="m-0!">
              待我处理
            </Typography.Title>
            <span className="tabular-nums" style={{ color: token.colorTextTertiary }}>
              {pendingTotal}
            </span>
          </div>
          <div className="pb-3">
            <ConceptFilterCapsule
              searchText={searchText}
              onSearchChange={changeSearchText}
              searchPlaceholder="搜索待确认概念的名称、别名或摘录"
            />
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        <div className="mx-auto flex max-w-[960px] flex-col gap-4">
          {listQuery.isLoading ? (
            <div className="flex justify-center py-12">
              <Spin />
            </div>
          ) : listQuery.isError ? (
            <Card size="small">
              {/* AC-R7-07 诚实四态：就近重试，绝不伪装空列表 */}
              <QueryErrorState
                error={listQuery.error}
                onRetry={() => void listQuery.refetch()}
                compact
              />
            </Card>
          ) : isEmpty ? (
            <Card className="py-8">
              <Empty
                description={trimmedQuery ? "没有符合搜索条件的待确认概念" : "没有待你处理的候选"}
              />
            </Card>
          ) : (
            <>
              {clusters.length > 0 ? (
                <SynonymClusterGroups
                  clusters={clusters}
                  items={items}
                  onOpenPending={onOpenPending}
                  onOpenConcept={onOpenConcept}
                />
              ) : null}
              <CentralPendingRelationsPanel
                enabled
                onOpenPending={onOpenPending}
                onOpenConcept={onOpenConcept}
              />
              <PendingGroupList
                groups={groups}
                excludedPendingKeys={excludedPendingKeys}
                splitByReadiness
                onOpenCard={openCard}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
