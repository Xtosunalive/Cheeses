import { DetailSectionLabel } from "@/components/shell/DetailPrimitives";
import { QueryErrorState } from "@/components/shell/QueryErrorState";
import type { PassageLinkRelationType, PassageRecord } from "@cheeses/shared";
import { Alert, Button, Empty, Spin, theme } from "antd";
import { SearchConceptCard } from "./SearchConceptCard";
import { SearchPassageCard } from "./SearchPassageCard";
import type { SearchConceptDisplayNode, SearchScopeTab } from "./search-workbench-helpers";

export interface SearchResultsListProps {
  debouncedQuery: string;
  scope: SearchScopeTab;
  loading: boolean;
  loadingMore: boolean;
  error: unknown;
  cursorInvalidated: boolean;
  conceptNodes: SearchConceptDisplayNode[];
  activeConceptId: string | null;
  activePassageId: string | null;
  expandedConceptIds: Record<string, boolean>;
  passages: PassageRecord[];
  nextCursor: string | null;
  onRefresh: () => void;
  onSelectConcept: (conceptId: string) => void;
  onSelectPassage: (passageId: string) => void;
  onToggleConceptExpand: (conceptId: string) => void;
  onOpenConcept: (conceptId: string) => void;
  onMarkFollowup: (
    sourcePassage: PassageRecord,
    targetPassage: PassageRecord,
    relationType: PassageLinkRelationType,
  ) => Promise<void>;
  onUndoLink: (linkId: string) => Promise<void>;
  onOpenDocument: (documentId: string, lineNo?: number) => void;
  onLoadMore: () => Promise<void>;
}

export function SearchResultsList({
  debouncedQuery,
  scope,
  loading,
  loadingMore,
  error,
  cursorInvalidated,
  conceptNodes,
  activeConceptId,
  activePassageId,
  expandedConceptIds,
  passages,
  nextCursor,
  onRefresh,
  onSelectConcept,
  onSelectPassage,
  onToggleConceptExpand,
  onOpenConcept,
  onMarkFollowup,
  onUndoLink,
  onOpenDocument,
  onLoadMore,
}: SearchResultsListProps) {
  const { token } = theme.useToken();
  const showConcepts = scope === "all" || scope === "concepts";
  const showPassages = scope === "all" || scope === "passages";
  const isEmptyResult =
    Boolean(debouncedQuery) &&
    !loading &&
    !error &&
    (!showConcepts || conceptNodes.length === 0) &&
    (!showPassages || passages.length === 0);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
      <div className="mx-auto w-full max-w-[920px] space-y-6 pb-8">
        {cursorInvalidated ? (
          <Alert
            type="warning"
            showIcon
            message="索引已更新或知识库已切换，请重新查询。"
            action={
              <Button size="small" onClick={onRefresh}>
                重新查询
              </Button>
            }
          />
        ) : null}

        {!debouncedQuery ? (
          <div className="py-12">
            <Empty description="输入关键词、精确编号或问题检索概念与原段" />
          </div>
        ) : loading ? (
          <div className="flex justify-center py-12">
            <Spin />
          </div>
        ) : error ? (
          <QueryErrorState error={error} onRetry={onRefresh} compact />
        ) : isEmptyResult ? (
          <div className="py-12">
            <Empty description="未找到匹配的概念或原段，可尝试更换关键词" />
          </div>
        ) : null}

        {!loading && !error && showConcepts && conceptNodes.length > 0 ? (
          <section className="space-y-3" data-testid="search-concepts-section">
            <DetailSectionLabel label="概念" meta={conceptNodes.length} />
            <div className="space-y-2.5">
              {conceptNodes.map((concept) => (
                <SearchConceptCard
                  key={concept.id}
                  concept={concept}
                  selected={activeConceptId === concept.id}
                  expanded={Boolean(expandedConceptIds[concept.id])}
                  onSelect={() => onSelectConcept(concept.id)}
                  onToggleExpand={() => onToggleConceptExpand(concept.id)}
                  onOpenConcept={onOpenConcept}
                />
              ))}
            </div>
          </section>
        ) : null}

        {!loading && !error && showPassages && passages.length > 0 ? (
          <section className="space-y-3" data-testid="search-passages-section">
            <DetailSectionLabel label="原段" meta={passages.length} />
            <div className="space-y-3">
              {passages.map((passage) => (
                <SearchPassageCard
                  key={passage.passage_id}
                  passage={passage}
                  selected={activePassageId === passage.passage_id}
                  onSelect={() => onSelectPassage(passage.passage_id)}
                  onMarkFollowup={onMarkFollowup}
                  onUndoLink={onUndoLink}
                  onOpenDocument={onOpenDocument}
                />
              ))}
            </div>

            {nextCursor ? (
              <div className="flex justify-center pt-2">
                <Button
                  loading={loadingMore}
                  onClick={() => void onLoadMore()}
                  data-testid="search-load-more"
                >
                  加载更多
                </Button>
              </div>
            ) : (
              <div className="micro pt-2 text-center" style={{ color: token.colorTextTertiary }}>
                已显示全部匹配原段
              </div>
            )}
          </section>
        ) : null}
      </div>
    </div>
  );
}
