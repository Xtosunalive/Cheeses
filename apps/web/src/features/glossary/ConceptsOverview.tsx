import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type {
  ConceptCard,
  ConceptGroup,
  ConceptGroupBy,
  ConceptGroupJump,
  ConceptStatusFilter,
} from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Button, Card, Empty, Spin, Tabs, Typography, theme } from "antd";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { ConceptCompactList } from "./ConceptCompactList";
import { ConceptFilterCapsule } from "./ConceptFilterCapsule";
import { ConceptGroupGrid } from "./ConceptGroupGrid";
import { ConceptGroupModal } from "./ConceptGroupModal";
import { GlossaryAssistEntry } from "./GlossaryAssistEntry";
import { PendingGroupList } from "./PendingGroupList";
import { CentralPendingRelationsPanel } from "./PendingRelationsSection";
import { SynonymClusterGroups, collectClusterPendingKeys } from "./SynonymClusterGroups";
import { installPointerTracker } from "./pointer-tracker";
import { readConceptViewMemory, writeConceptViewMemory } from "./view-memory";

export interface ConceptsOverviewProps {
  onOpenCertified: (conceptId: string) => void;
  onOpenPending: (pendingKey: string) => void;
  onOpenCreateConcept: () => void;
  /** 组卡头 `jump` 直达（服务端已解析目标，App 层负责路由）。 */
  onJumpTarget: (jump: ConceptGroupJump) => void;
  domainId?: string;
  embedded?: boolean;
  /** Initial list filters restored from the hash query (AC-R5-04 origin memory). */
  initialFilters?: {
    status?: ConceptStatusFilter;
    tag?: string;
    groupBy?: ConceptGroupBy;
    q?: string;
  };
  /** Writes filter changes back so they persist in the hash query. */
  onFiltersChange?: (filters: {
    status: ConceptStatusFilter;
    tag: string;
    groupBy: ConceptGroupBy;
    q: string;
  }) => void;
}

const STATUS_TABS: ReadonlyArray<{
  key: ConceptStatusFilter;
  label: string;
  testId: string;
}> = [
  { key: "all", label: "全部", testId: "concept-tab-all" },
  { key: "pending", label: "待确认", testId: "concept-tab-pending" },
  { key: "certified", label: "已确认", testId: "concept-tab-certified" },
  { key: "invalid", label: "格式异常", testId: "concept-tab-invalid" },
];

// 组卡网格视口分页估算（契约 07 §三.8：容器测一次可用宽高算行列，一屏不滚动）。
const GRID_GAP = 12;
const GROUP_CARD_UNIT_HEIGHT = 116;
const TWO_COL_MIN_WIDTH = 640; // 沿用 ZonesPanel 响应式先例（1 → 2 列）
const PAGE_VERTICAL_PADDING = 32;
const PAGINATION_RESERVE = 48;

/** 归并建议已涉及的 pending 卡不在下方列表重复呈现。 */
function isPendingCardIncluded(excludedPendingKeys: ReadonlySet<string>) {
  return (card: ConceptCard): boolean =>
    !(
      card.certification === "pending" &&
      card.pending_key &&
      excludedPendingKeys.has(card.pending_key)
    );
}

/** 滚动容器级一次测量（ResizeObserver；未测得前返回 0，由调用方走「展示全部」兜底）。 */
function useMeasuredSize(): [RefObject<HTMLDivElement | null>, { width: number; height: number }] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => setSize({ width: node.clientWidth, height: node.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, size];
}

export function ConceptsOverview({
  onOpenCertified,
  onOpenPending,
  onOpenCreateConcept,
  onJumpTarget,
  domainId,
  embedded = false,
  initialFilters,
  onFiltersChange,
}: ConceptsOverviewProps) {
  const { token } = theme.useToken();
  const [status, setStatus] = useState<ConceptStatusFilter>(initialFilters?.status ?? "all");
  const [selectedTag, setSelectedTag] = useState(initialFilters?.tag ?? "");
  const [groupBy, setGroupBy] = useState<ConceptGroupBy>(initialFilters?.groupBy ?? "domain");
  const [searchText, setSearchText] = useState(initialFilters?.q ?? "");
  // 返回态内存（AC-R12-05）：组卡页码 + 弹窗打开中的组 key + 页码（不入 URL）。
  const [groupPage, setGroupPage] = useState(() => readConceptViewMemory().groupPage);
  const [openGroup, setOpenGroup] = useState<{ key: string; page: number } | null>(null);
  // 容器级受控悬停键：悬停变化让全部兄弟卡重渲染，motion layout 投影才能对被推动的卡平滑补位
  const [hoveredCardKey, setHoveredCardKey] = useState<string | null>(null);
  // window 级指针坐标追踪（幂等）：真实移入判定的数据源
  useEffect(() => {
    installPointerTracker();
  }, []);
  const restoreDoneRef = useRef(false);

  const [viewportRef, viewportSize] = useMeasuredSize();

  const pushFilters = (next: {
    status: ConceptStatusFilter;
    tag: string;
    groupBy: ConceptGroupBy;
    q: string;
  }) => {
    onFiltersChange?.(next);
  };

  // 筛选 / 切视角 / 切页签变更：组卡网格回第 1 页并同步更新内存（契约 07 §三.8）。
  const resetGroupPage = () => {
    setGroupPage(1);
    writeConceptViewMemory({ groupPage: 1 });
  };

  const changeStatus = (next: ConceptStatusFilter) => {
    setStatus(next);
    resetGroupPage();
    pushFilters({ status: next, tag: selectedTag, groupBy, q: searchText });
  };

  const changeTag = (next: string) => {
    setSelectedTag(next);
    resetGroupPage();
    pushFilters({ status, tag: next, groupBy, q: searchText });
  };

  const changeGroupBy = (next: ConceptGroupBy) => {
    setGroupBy(next);
    resetGroupPage();
    pushFilters({ status, tag: selectedTag, groupBy: next, q: searchText });
  };

  const changeSearchText = (next: string) => {
    setSearchText(next);
    resetGroupPage();
    pushFilters({ status, tag: selectedTag, groupBy, q: next });
  };

  const resetFilters = () => {
    setStatus("all");
    setSelectedTag("");
    setSearchText("");
    resetGroupPage();
    pushFilters({ status: "all", tag: "", groupBy, q: "" });
  };

  const queryParams = {
    status,
    tag: selectedTag || undefined,
    ...(domainId ? { domain_id: domainId } : {}),
    ...(groupBy !== "domain" ? { group_by: groupBy } : {}),
    q: searchText.trim() || undefined,
  };

  const listQuery = useQuery({
    queryKey: queryKeys.concepts(queryParams),
    queryFn: () => apiClient.listConcepts(queryParams),
  });

  const counts = listQuery.data?.counts ?? { all: 0, pending: 0, certified: 0, invalid: 0 };
  const tags = listQuery.data?.tags ?? [];
  const items = listQuery.data?.items ?? [];
  const groups: ConceptGroup[] = listQuery.data?.groups ?? [];
  // M9：待确认页签顶部的同义归并建议组（仅 status=pending 且存在建议时渲染）。
  const clusters = listQuery.data?.clusters ?? [];
  const showClusters = status === "pending" && clusters.length > 0;
  const excludedPendingKeys = useMemo(() => collectClusterPendingKeys(clusters), [clusters]);
  const visibleItems = useMemo(
    () => items.filter(isPendingCardIncluded(excludedPendingKeys)),
    [items, excludedPendingKeys],
  );

  const isGridTab = status === "all" || status === "certified";
  const cols = Math.min(960, viewportSize.width - 48) >= TWO_COL_MIN_WIDTH ? 2 : 1;
  const rows =
    viewportSize.height > 0
      ? Math.max(
          1,
          Math.floor(
            (viewportSize.height - PAGE_VERTICAL_PADDING - PAGINATION_RESERVE + GRID_GAP) /
              (GROUP_CARD_UNIT_HEIGHT + GRID_GAP),
          ),
        )
      : Number.POSITIVE_INFINITY;
  const pageSize = cols * rows;
  const totalPages = Number.isFinite(pageSize)
    ? Math.max(1, Math.ceil(groups.length / pageSize))
    : 1;
  const displayPage = Math.min(Math.max(1, groupPage), totalPages);

  useEffect(() => {
    if (groupPage > totalPages) {
      setGroupPage(totalPages);
      writeConceptViewMemory({ groupPage: totalPages });
    }
  }, [groupPage, totalPages]);

  // 返回态恢复：数据首次就绪时按内存重开弹窗（组不存在则清掉内存，AC-R12-05）。
  useEffect(() => {
    if (restoreDoneRef.current || !listQuery.data) return;
    restoreDoneRef.current = true;
    const memory = readConceptViewMemory();
    if (!memory.openGroupKey) return;
    const exists = groups.some((group) => group.key === memory.openGroupKey);
    if (exists) {
      setOpenGroup({ key: memory.openGroupKey, page: memory.openGroupPage });
    } else {
      writeConceptViewMemory({ openGroupKey: null, openGroupPage: 1 });
    }
  }, [listQuery.data, groups]);

  const handlePageChange = (page: number) => {
    setGroupPage(page);
    writeConceptViewMemory({ groupPage: page });
  };

  const openGroupModal = (group: ConceptGroup) => {
    setOpenGroup({ key: group.key, page: 1 });
    writeConceptViewMemory({ openGroupKey: group.key, openGroupPage: 1 });
  };

  const closeGroupModal = () => {
    setOpenGroup(null);
    writeConceptViewMemory({ openGroupKey: null, openGroupPage: 1 });
  };
  const openCard = (card: ConceptCard) => {
    if (card.certification === "pending") {
      onOpenPending(card.pending_key ?? card.id);
    } else {
      onOpenCertified(card.id);
    }
  };
  const handleJumpTarget = (jump: ConceptGroupJump) => {
    writeConceptViewMemory({ openGroupKey: null, openGroupPage: 1 });
    onJumpTarget(jump);
  };
  const openGroupData = openGroup
    ? (groups.find((group) => group.key === openGroup.key) ?? null)
    : null;

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      style={{ background: token.colorBgContainer }}
      data-testid="concepts-overview"
    >
      {embedded ? null : <SemanticPageTitle title="概念库" />}
      <div
        className="shrink-0 px-6 pt-3"
        style={{
          background: token.colorBgContainer,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <div className="mx-auto max-w-[960px] space-y-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <ConceptFilterCapsule
              searchText={searchText}
              onSearchChange={changeSearchText}
              tags={tags}
              selectedTag={selectedTag}
              onTagChange={changeTag}
              groupBy={groupBy}
              onGroupByChange={changeGroupBy}
              onCreateConcept={onOpenCreateConcept}
            />
            <GlossaryAssistEntry domainId={domainId} />
          </div>
          <Tabs
            size="small"
            activeKey={status}
            onChange={(key) => changeStatus(key as ConceptStatusFilter)}
            tabBarStyle={{ marginBottom: 0 }}
            items={STATUS_TABS.map((tab) => ({
              key: tab.key,
              label: (
                <span data-testid={tab.testId} className="inline-flex items-center gap-1.5">
                  <span>{tab.label}</span>
                  <span className="tabular-nums" style={{ color: token.colorTextTertiary }}>
                    {counts[tab.key]}
                  </span>
                </span>
              ),
            }))}
          />
        </div>
      </div>

      <div ref={viewportRef} className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        <div className="mx-auto flex max-w-[960px] flex-col gap-3">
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
          ) : (
            <>
              {showClusters ? (
                <SynonymClusterGroups
                  clusters={clusters}
                  items={items}
                  onOpenPending={onOpenPending}
                  onOpenConcept={onOpenCertified}
                />
              ) : null}
              <CentralPendingRelationsPanel
                enabled={status === "pending" && !domainId}
                onOpenPending={onOpenPending}
                onOpenConcept={onOpenCertified}
              />
              {visibleItems.length === 0 ? (
                showClusters ? null : (
                  <Card className="py-8">
                    <Empty description="没有符合当前筛选条件的概念">
                      {status !== "all" || selectedTag || searchText ? (
                        <Button size="small" onClick={resetFilters}>
                          重置筛选
                        </Button>
                      ) : null}
                    </Empty>
                  </Card>
                )
              ) : isGridTab ? (
                <ConceptGroupGrid
                  groups={groups}
                  groupBy={groupBy}
                  cols={cols}
                  pageSize={pageSize}
                  page={displayPage}
                  onPageChange={handlePageChange}
                  hoveredCardKey={hoveredCardKey}
                  onHoverCardKeyChange={setHoveredCardKey}
                  onOpenGroup={openGroupModal}
                  onOpenCard={openCard}
                  onJump={handleJumpTarget}
                />
              ) : status === "pending" ? (
                // ADR-095：待确认候选按分节隔离选择，每个分组头带本组全选与批量操作
                <PendingGroupList
                  groups={groups}
                  excludedPendingKeys={excludedPendingKeys}
                  onOpenCard={openCard}
                />
              ) : (
                <ConceptCompactList
                  groups={groups}
                  groupBy={groupBy}
                  excludedPendingKeys={excludedPendingKeys}
                  onOpenCard={openCard}
                />
              )}
            </>
          )}
        </div>
      </div>

      <ConceptGroupModal
        open={Boolean(openGroup)}
        group={openGroupData}
        groupBy={groupBy}
        initialPage={openGroup?.page ?? 1}
        onClose={closeGroupModal}
        hoveredCardKey={hoveredCardKey}
        onHoverCardKeyChange={setHoveredCardKey}
        onOpenCard={openCard}
        onPageChange={(page) => writeConceptViewMemory({ openGroupPage: page })}
      />
    </div>
  );
}
