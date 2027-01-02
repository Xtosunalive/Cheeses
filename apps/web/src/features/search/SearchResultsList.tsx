import { DetailSectionLabel } from "@/components/shell/DetailPrimitives";
import { QueryErrorState } from "@/components/shell/QueryErrorState";
import type {
  PassageRecord,
  PassageSearchDegradedReason,
  SearchDocumentHit as SearchDocumentHitData,
} from "@cheeses/shared";
import { Alert, Button, Empty, Spin, theme } from "antd";
import type { ReactNode } from "react";
import { SearchConceptCard } from "./SearchConceptCard";
import { SearchDocumentHit } from "./SearchDocumentHit";
import { SearchPassageCard } from "./SearchPassageCard";
import type { SearchConceptDisplayNode, SearchScopeTab } from "./search-workbench-helpers";

const ENDPOINT_DEGRADED_REASONS: ReadonlySet<PassageSearchDegradedReason> = new Set([
  "embedding_endpoint_unreachable",
  "embedding_endpoint_timeout",
  "embedding_endpoint_error",
  "embedding_pii_blocked",
]);

export interface SearchResultsListProps {
  debouncedQuery: string;
  scope: SearchScopeTab;
  loading: boolean;
  loadingMore: boolean;
  documentsLoadingMore?: boolean;
  conceptsLoadingMore?: boolean;
  error: unknown;
  cursorInvalidated: boolean;
  documents?: SearchDocumentHitData[];
  documentsNextCursor?: string | null;
  conceptNodes: SearchConceptDisplayNode[];
  conceptsNextCursor?: string | null;
  activeConceptId: string | null;
  activePassageId: string | null;
  expandedConceptIds: Record<string, boolean>;
  passages: PassageRecord[];
  passageDegradedReason?: PassageSearchDegradedReason;
  nextCursor: string | null;
  onRefresh: () => void;
  onSelectConcept: (conceptId: string) => void;
  onSelectPassage: (passageId: string) => void;
  onToggleConceptExpand: (conceptId: string) => void;
  onOpenConcept: (conceptId: string) => void;
  onOpenDocument: (documentId: string, lineNo?: number) => void;
  onLoadMore: () => Promise<void>;
  onLoadMoreDocuments?: () => Promise<void>;
  onLoadMoreConcepts?: () => Promise<void>;
  emptyHomeNode?: ReactNode;
  onCapturePassage?: (passage: PassageRecord) => void;
}

function SearchStatusNotice({
  debouncedQuery,
  loading,
  error,
  isEmptyResult,
  cursorInvalidated,
  showPassages,
  showVectorDegradedAlert,
  emptyHomeNode,
  onRefresh,
}: {
  debouncedQuery: string;
  loading: boolean;
  error: unknown;
  isEmptyResult: boolean;
  cursorInvalidated: boolean;
  showPassages: boolean;
  showVectorDegradedAlert: boolean;
  emptyHomeNode?: ReactNode;
  onRefresh: () => void;
}) {
  return (
    <>
      {cursorInvalidated ? (
        <Alert
          type="warning"
          showIcon
          title="索引已更新或知识库已切换，请重新查询。"
          data-testid="search-cursor-invalidated-alert"
          action={
            <Button size="small" onClick={onRefresh} data-testid="search-cursor-refresh-btn">
              重新查询
            </Button>
          }
        />
      ) : null}

      {Boolean(debouncedQuery) && !loading && !error && showPassages && showVectorDegradedAlert ? (
        <Alert
          type="warning"
          showIcon
          title="语义搜索暂时不可用，已切换为关键词匹配"
          data-testid="search-vector-degraded-alert"
        />
      ) : null}

      {!debouncedQuery ? (
        (emptyHomeNode ?? (
          <div className="py-12">
            <Empty description="输入关键词、精确编号或问题检索文档、原段与概念" />
          </div>
        ))
      ) : loading ? (
        <div className="flex justify-center py-12">
          <Spin />
        </div>
      ) : error ? (
        <QueryErrorState error={error} onRetry={onRefresh} compact />
      ) : isEmptyResult ? (
        <div className="py-12">
          <Empty description="未找到匹配的文档、概念或原段，可尝试更换关键词" />
        </div>
      ) : null}
    </>
  );
}

export function SearchResultsList({
  debouncedQuery,
  scope,
  loading,
  loadingMore,
  documentsLoadingMore = false,
  conceptsLoadingMore = false,
  error,
  cursorInvalidated,
  documents = [],
  documentsNextCursor = null,
  conceptNodes,
  conceptsNextCursor = null,
  activeConceptId,
  activePassageId,
  expandedConceptIds,
  passages,
  passageDegradedReason,
  nextCursor,
  onRefresh,
  onSelectConcept,
  onSelectPassage,
  onToggleConceptExpand,
  onOpenConcept,
  onOpenDocument,
  onLoadMore,
  onLoadMoreDocuments,
  onLoadMoreConcepts,
  emptyHomeNode,
  onCapturePassage,
}: SearchResultsListProps) {
  const { token } = theme.useToken();
  const showDocuments = scope === "all" || scope === "documents";
  const showConcepts = scope === "all" || scope === "concepts";
  const showPassages = scope === "all" || scope === "passages";
  const showVectorDegradedAlert =
    passageDegradedReason !== undefined && ENDPOINT_DEGRADED_REASONS.has(passageDegradedReason);
  const isEmptyResult =
    Boolean(debouncedQuery) &&
    !loading &&
    !error &&
    (!showDocuments || documents.length === 0) &&
    (!showConcepts || conceptNodes.length === 0) &&
    (!showPassages || passages.length === 0);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
      <div className="mx-auto w-full max-w-[920px] space-y-6 pb-8">
        <SearchStatusNotice
          debouncedQuery={debouncedQuery}
          loading={loading}
          error={error}
          isEmptyResult={isEmptyResult}
          cursorInvalidated={cursorInvalidated}
          showPassages={showPassages}
          showVectorDegradedAlert={showVectorDegradedAlert}
          emptyHomeNode={emptyHomeNode}
          onRefresh={onRefresh}
        />

        {!loading && !error && showDocuments && documents.length > 0 ? (
          <section className="space-y-3" data-testid="search-documents-section">
            <DetailSectionLabel label="文档" meta={documents.length} />
            <div className="space-y-2.5">
              {documents.map((doc) => (
                <SearchDocumentHit key={doc.id} hit={doc} onOpenDocument={onOpenDocument} />
              ))}
            </div>
            {documentsNextCursor && onLoadMoreDocuments ? (
              <div className="flex justify-center pt-1">
                <Button
                  loading={documentsLoadingMore}
                  onClick={() => void onLoadMoreDocuments()}
                  data-testid="search-load-more-documents"
                >
                  加载更多文档
                </Button>
              </div>
            ) : null}
          </section>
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
            {conceptsNextCursor && onLoadMoreConcepts ? (
              <div className="flex justify-center pt-1">
                <Button
                  loading={conceptsLoadingMore}
                  onClick={() => void onLoadMoreConcepts()}
                  data-testid="search-load-more-concepts"
                >
                  加载更多概念
                </Button>
              </div>
            ) : null}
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
                  onOpenDocument={onOpenDocument}
                  onCapturePassage={onCapturePassage}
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
