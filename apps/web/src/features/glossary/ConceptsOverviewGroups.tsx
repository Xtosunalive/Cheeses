import { QueryErrorState } from "@/components/shell/QueryErrorState";
import type {
  ConceptCard,
  ConceptGroup,
  ConceptGroupJump,
  ConceptStatusFilter,
} from "@cheeses/shared";
import { Card, Spin } from "antd";
import type { ComponentProps, ReactNode } from "react";
import { ConceptCompactList } from "./ConceptCompactList";
import { ConceptGroupGrid } from "./ConceptGroupGrid";
import { PendingGroupList } from "./PendingGroupList";
import { CentralPendingRelationsPanel } from "./PendingRelationsSection";
import { SynonymClusterGroups } from "./SynonymClusterGroups";

export function ConceptsOverviewGroups(props: {
  listLoading: boolean;
  isError: boolean;
  error: unknown;
  onRetry: () => void;
  showClusters: boolean;
  clusters: ComponentProps<typeof SynonymClusterGroups>["clusters"];
  items: ConceptCard[];
  visibleItems: ConceptCard[];
  status: ConceptStatusFilter;
  domainId?: string;
  isGridTab: boolean;
  displayGroups: ConceptGroup[];
  groupBy: ComponentProps<typeof ConceptGroupGrid>["groupBy"];
  groupSummaryTotalsByKey: ComponentProps<typeof ConceptGroupGrid>["groupSummaryTotalsByKey"];
  cols: number;
  pageSize: number;
  displayPage: number;
  hoveredCardKey: string | null;
  excludedPendingKeys: ReadonlySet<string>;
  emptyState: ReactNode;
  onPageChange: (page: number) => void;
  onHoverCardKeyChange: (key: string | null) => void;
  onOpenGroup: (group: ConceptGroup) => void;
  onOpenCard: (card: ConceptCard) => void;
  onJump: (jump: ConceptGroupJump) => void;
  onOpenPending: (pendingKey: string) => void;
  onOpenCertified: (conceptId: string) => void;
}) {
  if (props.listLoading) {
    return (
      <div className="flex justify-center py-12" data-testid="concept-list-loading">
        <Spin />
      </div>
    );
  }
  if (props.isError) {
    return (
      <Card size="small">
        <QueryErrorState error={props.error} onRetry={props.onRetry} compact />
      </Card>
    );
  }

  return (
    <>
      {props.showClusters ? (
        <SynonymClusterGroups
          clusters={props.clusters}
          items={props.items}
          onOpenPending={props.onOpenPending}
          onOpenConcept={props.onOpenCertified}
        />
      ) : null}
      <CentralPendingRelationsPanel
        enabled={props.status === "pending" && !props.domainId}
        onOpenPending={props.onOpenPending}
        onOpenConcept={props.onOpenCertified}
      />
      {props.visibleItems.length === 0 ? (
        props.showClusters ? null : (
          <Card className="py-8" data-testid="concept-list-empty">
            {props.emptyState}
          </Card>
        )
      ) : props.isGridTab ? (
        <ConceptGroupGrid
          groups={props.displayGroups}
          groupBy={props.groupBy}
          groupSummaryTotalsByKey={props.groupSummaryTotalsByKey}
          cols={props.cols}
          pageSize={props.pageSize}
          page={props.displayPage}
          onPageChange={props.onPageChange}
          hoveredCardKey={props.hoveredCardKey}
          onHoverCardKeyChange={props.onHoverCardKeyChange}
          onOpenGroup={props.onOpenGroup}
          onOpenCard={props.onOpenCard}
          onJump={props.onJump}
        />
      ) : props.status === "pending" ? (
        <PendingGroupList
          groups={props.displayGroups}
          excludedPendingKeys={props.excludedPendingKeys}
          onOpenCard={props.onOpenCard}
        />
      ) : (
        <ConceptCompactList
          groups={props.displayGroups}
          groupBy={props.groupBy}
          excludedPendingKeys={props.excludedPendingKeys}
          onOpenCard={props.onOpenCard}
        />
      )}
    </>
  );
}
