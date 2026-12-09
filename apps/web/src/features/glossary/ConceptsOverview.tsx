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
import { Button, Card, Empty, Segmented, Spin, Tabs, theme } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { ConceptCompactList } from "./ConceptCompactList";
import { ConceptFilterCapsule } from "./ConceptFilterCapsule";
import { ConceptGroupGrid } from "./ConceptGroupGrid";
import { ConceptGroupModal } from "./ConceptGroupModal";
import { ConceptTableView } from "./ConceptTableView";
import { GlossaryAssistEntry } from "./GlossaryAssistEntry";
import { PendingGroupList } from "./PendingGroupList";
import { CentralPendingRelationsPanel } from "./PendingRelationsSection";
import { SynonymClusterGroups, collectClusterPendingKeys } from "./SynonymClusterGroups";
import {
  CONCEPT_STATUS_TABS,
  type ConceptOverviewGroupBy,
  computeGroupGridLayout,
  isConceptOverviewLocalGroupBy,
  isPendingCardIncluded,
  useMeasuredSize,
} from "./concept-overview-layout";
import { installPointerTracker } from "./pointer-tracker";
import { useConceptLocalGrouping } from "./useConceptLocalGrouping";
import { readConceptViewMemory, writeConceptViewMemory } from "./view-memory";

export interface ConceptsOverviewProps {
  onOpenCertified: (conceptId: string) => void;
  onOpenPending: (pendingKey: string) => void;
  onOpenCreateConcept: () => void;
  /** 组卡头 `jump` 直达（服务端已解析目标，App 层负责路由）。 */
  onJumpTarget: (jump: ConceptGroupJump) => void;
  /** 建图建议证据 `L{n}` 行下钻（v3.1 返工轮 2；缺省时命中行只展示不跳转）。 */
  onOpenDocument?: (documentId: string, lineNo?: number) => void;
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
    groupBy: ConceptOverviewGroupBy;
    q: string;
  }) => void;
}

export function ConceptsOverview({
  onOpenCertified,
  onOpenPending,
  onOpenCreateConcept,
  onJumpTarget,
  onOpenDocument,
  domainId,
  embedded = false,
  initialFilters,
  onFiltersChange,
}: ConceptsOverviewProps) {
  const { token } = theme.useToken();
  const [status, setStatus] = useState<ConceptStatusFilter>(initialFilters?.status ?? "all");
  const [selectedTag, setSelectedTag] = useState(initialFilters?.tag ?? "");
  // v3.1 M25：分组维度扩 type / lifecycle（本地分组）；初始值优先 URL hash，回落会话记忆
  const [groupBy, setGroupBy] = useState<ConceptOverviewGroupBy>(
    initialFilters?.groupBy ?? readConceptViewMemory().groupBy,
  );
  const [searchText, setSearchText] = useState(initialFilters?.q ?? "");
  const [viewMode, setViewMode] = useState<"cards" | "table">("cards");
  const [groupPage, setGroupPage] = useState(() => readConceptViewMemory().groupPage);
  const [openGroup, setOpenGroup] = useState<{ key: string; page: number } | null>(null);
  const [hoveredCardKey, setHoveredCardKey] = useState<string | null>(null);
  useEffect(() => {
    installPointerTracker();
  }, []);
  const restoreDoneRef = useRef(false);
  const [viewportRef, viewportSize] = useMeasuredSize();

  const resetGroupPage = () => {
    setGroupPage(1);
    writeConceptViewMemory({ groupPage: 1 });
  };
  const applyFilter = (
    patch: Partial<{
      status: ConceptStatusFilter;
      tag: string;
      groupBy: ConceptOverviewGroupBy;
      q: string;
    }>,
  ) => {
    const next = {
      status: patch.status ?? status,
      tag: patch.tag ?? selectedTag,
      groupBy: patch.groupBy ?? groupBy,
      q: patch.q ?? searchText,
    };
    if (patch.status !== undefined) setStatus(patch.status);
    if (patch.tag !== undefined) setSelectedTag(patch.tag);
    if (patch.groupBy !== undefined) {
      setGroupBy(patch.groupBy);
      // v3.1 M25：分组视角记忆兼容本地维度（type / lifecycle，会话级，不入 URL hash）
      writeConceptViewMemory({ groupBy: patch.groupBy });
    }
    if (patch.q !== undefined) setSearchText(patch.q);
    resetGroupPage();
    onFiltersChange?.(next);
  };
  const resetFilters = () => applyFilter({ status: "all", tag: "", q: "" });

  const isLocalGroupBy = isConceptOverviewLocalGroupBy(groupBy);
  // v3.1 M25：本地分组维度不传 server group_by（shared 契约冻结，仅 domain/dir/file 合法）
  const serverGroupBy: ConceptGroupBy | undefined =
    groupBy === "dir" || groupBy === "file" ? groupBy : undefined;
  const queryParams = {
    status,
    tag: selectedTag || undefined,
    ...(domainId ? { domain_id: domainId } : {}),
    ...(serverGroupBy ? { group_by: serverGroupBy } : {}),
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

  // v3.1 M25：本地分组维度（type / lifecycle）的成员归组与组级汇总——计数一律与成员
  // 同源本地聚合（终验裁决 #64 硬伤 2），任何筛选态下组头计数与组内详情一致。
  const { displayGroups, groupSummaryTotalsByKey } = useConceptLocalGrouping({
    groupBy,
    items,
    serverGroups: groups,
  });
  // M9：待确认页签顶部的同义归并建议组（仅 status=pending 且存在建议时渲染）。
  const clusters = listQuery.data?.clusters ?? [];
  const showClusters = status === "pending" && clusters.length > 0;
  const excludedPendingKeys = useMemo(() => collectClusterPendingKeys(clusters), [clusters]);
  const visibleItems = useMemo(
    () => items.filter(isPendingCardIncluded(excludedPendingKeys)),
    [items, excludedPendingKeys],
  );
  const groupDomainNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const g of groups) {
      if (g.jump?.kind === "domain") map.set(g.jump.domain_id, g.label);
    }
    return map;
  }, [groups]);

  const isGridTab = status === "all" || status === "certified";
  const { cols, pageSize, totalPages, displayPage } = computeGroupGridLayout(
    viewportSize,
    displayGroups.length,
    groupPage,
  );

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
    const exists = displayGroups.some((group) => group.key === memory.openGroupKey);
    if (exists) {
      setOpenGroup({ key: memory.openGroupKey, page: memory.openGroupPage });
    } else {
      writeConceptViewMemory({ openGroupKey: null, openGroupPage: 1 });
    }
  }, [listQuery.data, displayGroups]);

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
    ? (displayGroups.find((group) => group.key === openGroup.key) ?? null)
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
              onSearchChange={(q) => applyFilter({ q })}
              tags={tags}
              selectedTag={selectedTag}
              onTagChange={(tag) => applyFilter({ tag })}
              groupBy={groupBy}
              onGroupByChange={(nextGroupBy) => applyFilter({ groupBy: nextGroupBy })}
              onCreateConcept={onOpenCreateConcept}
            />
            <GlossaryAssistEntry
              domainId={domainId}
              onOpenCertified={onOpenCertified}
              onOpenDocument={onOpenDocument}
            />
          </div>
          <Tabs
            size="small"
            activeKey={status}
            onChange={(key) => applyFilter({ status: key as ConceptStatusFilter })}
            tabBarStyle={{ marginBottom: 0 }}
            tabBarExtraContent={
              <Segmented<"cards" | "table">
                size="small"
                value={viewMode}
                onChange={setViewMode}
                options={[
                  { label: "组卡", value: "cards" },
                  { label: "表格", value: "table" },
                ]}
                aria-label="视图切换"
                data-testid="concept-view-switch"
              />
            }
            items={CONCEPT_STATUS_TABS.map((tab) => ({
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
          {viewMode === "table" ? (
            <ConceptTableView
              items={visibleItems}
              domainNameById={groupDomainNames}
              groupDimension={isLocalGroupBy ? groupBy : undefined}
              isLoading={listQuery.isLoading}
              isError={listQuery.isError}
              error={listQuery.error}
              onRetry={() => void listQuery.refetch()}
              hasActiveFilters={status !== "all" || Boolean(selectedTag) || Boolean(searchText)}
              onResetFilters={resetFilters}
              onOpenCertified={onOpenCertified}
              onOpenPending={onOpenPending}
            />
          ) : listQuery.isLoading ? (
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
                  groups={displayGroups}
                  groupBy={groupBy}
                  groupSummaryTotalsByKey={groupSummaryTotalsByKey}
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
                  groups={displayGroups}
                  excludedPendingKeys={excludedPendingKeys}
                  onOpenCard={openCard}
                />
              ) : (
                <ConceptCompactList
                  groups={displayGroups}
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
