import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import type { ConceptGroupJump, ConceptStatusFilter } from "@cheeses/shared";
import { DEFAULT_DOMAIN_ID } from "@cheeses/shared";
import { Button, Segmented, Switch, Tabs, Tooltip, Typography, theme } from "antd";
import { Plus } from "lucide-react";
import { ConceptEmptyState, resolveConceptEmptyVariant } from "./ConceptEmptyState";
import { ConceptFilterCapsule } from "./ConceptFilterCapsule";
import { ConceptGroupModal } from "./ConceptGroupModal";
import { ConceptTableView } from "./ConceptTableView";
import { ConceptsOverviewGroups } from "./ConceptsOverviewGroups";
import { CONCEPT_STATUS_TABS } from "./concept-overview-layout";
import type {
  ConceptOverviewInitialFilters,
  ConceptOverviewRouteFilters,
} from "./use-concept-overview-filters";
import { useConceptsOverviewState } from "./useConceptsOverviewState";
import { writeConceptViewMemory } from "./view-memory";

export interface ConceptsOverviewProps {
  onOpenCertified: (conceptId: string) => void;
  onOpenPending: (pendingKey: string) => void;
  onOpenCreateConcept: () => void;
  onJumpTarget: (jump: ConceptGroupJump) => void;
  onOpenDocument?: (documentId: string, lineNo?: number) => void;
  domainId?: string;
  embedded?: boolean;
  pendingCount?: number;
  scopeLabel?: string;
  onGoPending?: () => void;
  onGoSearch?: () => void;
  onTryDemo?: () => void;
  tryingDemo?: boolean;
  initialFilters?: ConceptOverviewInitialFilters;
  onFiltersChange?: (filters: ConceptOverviewRouteFilters) => void;
}

function ConceptsOverviewTabExtras({
  outdatedOnly,
  onOutdatedOnlyChange,
  outdatedCount,
  viewMode,
  onViewModeChange,
}: {
  outdatedOnly: boolean;
  onOutdatedOnlyChange: (next: boolean) => void;
  outdatedCount: number;
  viewMode: "cards" | "table";
  onViewModeChange: (next: "cards" | "table") => void;
}) {
  const { token } = theme.useToken();
  return (
    <div className="flex items-center gap-3">
      <span className="inline-flex items-center gap-1.5 select-none">
        <Switch
          size="small"
          checked={outdatedOnly}
          onChange={onOutdatedOnlyChange}
          aria-label="仅看待更新"
          data-testid="concept-outdated-only-switch"
        />
        <Typography.Text type="secondary" className="micro">
          仅看待更新
        </Typography.Text>
        {outdatedCount > 0 ? (
          <span
            className="micro tabular-nums"
            style={{ color: token.colorWarning }}
            data-testid="concept-outdated-count"
          >
            {outdatedCount}
          </span>
        ) : null}
      </span>
      <Segmented<"cards" | "table">
        size="small"
        value={viewMode}
        onChange={onViewModeChange}
        options={[
          { label: "组卡", value: "cards" },
          { label: "表格", value: "table" },
        ]}
        aria-label="视图切换"
        data-testid="concept-view-switch"
      />
    </div>
  );
}

export function ConceptsOverview({
  onOpenCertified,
  onOpenPending,
  onOpenCreateConcept,
  onJumpTarget,
  onOpenDocument,
  domainId,
  embedded = false,
  pendingCount = 0,
  scopeLabel,
  onGoPending,
  onGoSearch,
  onTryDemo,
  tryingDemo,
  initialFilters,
  onFiltersChange,
}: ConceptsOverviewProps) {
  const { token } = theme.useToken();
  const state = useConceptsOverviewState({
    domainId,
    initialFilters,
    onFiltersChange,
    onOpenCertified,
    onOpenPending,
    onJumpTarget,
  });

  const emptyState = (
    <ConceptEmptyState
      variant={resolveConceptEmptyVariant({
        totalCount: state.counts.all,
        status: state.status,
        hasTag: Boolean(state.selectedTag),
        hasQuery: Boolean(state.searchText.trim()),
        inCustomDomain: Boolean(domainId) && domainId !== DEFAULT_DOMAIN_ID,
      })}
      scopeLabel={scopeLabel}
      onCreateConcept={onOpenCreateConcept}
      onGoPending={pendingCount > 0 ? onGoPending : undefined}
      onGoSearch={onGoSearch}
      onTryDemo={onTryDemo}
      tryingDemo={tryingDemo}
      onResetFilters={state.resetFilters}
    />
  );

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
              searchText={state.searchText}
              onSearchChange={(q) => state.applyFilter({ q })}
              tags={state.tags}
              selectedTag={state.selectedTag}
              onTagChange={(tag) => state.applyFilter({ tag })}
              groupBy={state.groupBy}
              onGroupByChange={(nextGroupBy) => state.applyFilter({ groupBy: nextGroupBy })}
              inDomain={Boolean(domainId)}
            />
            <div className="ml-auto flex flex-nowrap items-center gap-2.5">
              <Tooltip title="新建概念" trigger={["hover", "focus"]}>
                <Button
                  type="primary"
                  aria-label="新建概念"
                  icon={<Plus />}
                  onClick={onOpenCreateConcept}
                  data-testid="btn-create-concept"
                />
              </Tooltip>
            </div>
          </div>
          <Tabs
            size="small"
            activeKey={state.status}
            onChange={(key) => state.applyFilter({ status: key as ConceptStatusFilter })}
            tabBarStyle={{ marginBottom: 0 }}
            tabBarExtraContent={
              <ConceptsOverviewTabExtras
                outdatedOnly={state.outdatedOnly}
                onOutdatedOnlyChange={state.setOutdatedOnly}
                outdatedCount={state.outdatedCount}
                viewMode={state.viewMode}
                onViewModeChange={state.setViewMode}
              />
            }
            items={CONCEPT_STATUS_TABS.map((tab) => ({
              key: tab.key,
              label: (
                <span data-testid={tab.testId} className="inline-flex items-center gap-1.5">
                  <span>{tab.label}</span>
                  <span className="tabular-nums" style={{ color: token.colorTextTertiary }}>
                    {state.counts[tab.key]}
                  </span>
                </span>
              ),
            }))}
          />
        </div>
      </div>

      <div ref={state.viewportRef} className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        <div className="mx-auto flex max-w-[960px] flex-col gap-3">
          {state.viewMode === "table" ? (
            <ConceptTableView
              items={state.visibleItems}
              domainNameById={state.groupDomainNames}
              groupDimension={
                state.isLocalGroupBy ? (state.groupBy as "type" | "lifecycle") : undefined
              }
              isLoading={state.listLoading}
              isError={state.listQuery.isError}
              error={state.listQuery.error}
              onRetry={() => void state.listQuery.refetch()}
              onResetFilters={state.resetFilters}
              emptyState={emptyState}
              onOpenCertified={onOpenCertified}
              onOpenPending={onOpenPending}
            />
          ) : (
            <ConceptsOverviewGroups
              listLoading={state.listLoading}
              isError={state.listQuery.isError}
              error={state.listQuery.error}
              onRetry={() => void state.listQuery.refetch()}
              items={state.items}
              visibleItems={state.visibleItems}
              status={state.status}
              domainId={domainId}
              isGridTab={state.isGridTab}
              displayGroups={state.displayGroups}
              groupSummaryTotalsByKey={state.groupSummaryTotalsByKey}
              groupBy={state.groupBy}
              cols={state.cols}
              pageSize={state.pageSize}
              displayPage={state.displayPage}
              hoveredCardKey={state.hoveredCardKey}
              emptyState={emptyState}
              onPageChange={state.handlePageChange}
              onHoverCardKeyChange={state.setHoveredCardKey}
              onOpenGroup={state.openGroupModal}
              onOpenCard={state.openCard}
              onJump={state.handleJumpTarget}
              onOpenPending={onOpenPending}
              onOpenCertified={onOpenCertified}
            />
          )}
        </div>
      </div>

      <ConceptGroupModal
        open={Boolean(state.openGroup)}
        group={state.openGroupData}
        groupBy={state.groupBy}
        initialPage={state.openGroup?.page ?? 1}
        onClose={state.closeGroupModal}
        hoveredCardKey={state.hoveredCardKey}
        onHoverCardKeyChange={state.setHoveredCardKey}
        onOpenCard={state.openCard}
        onPageChange={(page) => writeConceptViewMemory({ openGroupPage: page })}
      />
    </div>
  );
}
