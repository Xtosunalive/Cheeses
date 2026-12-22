import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { comparisonReturn, consumeComparison, rememberComparison } from "@/features/sources";
import { useQueryClient } from "@tanstack/react-query";
import { Input, Segmented, Switch, Tooltip, theme } from "antd";
import { Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { SearchConceptPreviewPanel } from "./SearchConceptPreviewPanel";
import { SearchPassagePreviewPanel } from "./SearchPassagePreviewPanel";
import { SearchResultsList } from "./SearchResultsList";
import type { SearchScopeTab } from "./search-workbench-helpers";
import { useSearchWorkbench } from "./useSearchWorkbench";

export interface SearchWorkbenchViewProps {
  initialQuery?: string;
  libraryName?: string;
  onOpenConcept: (conceptId: string) => void;
  onOpenPendingConcept?: (pendingKey: string) => void;
  onOpenDocument: (documentId: string, lineNo?: number) => void;
  onOpenZone?: (zoneId: string) => void;
}

function useComparisonNavigation(
  initialQuery: string,
  libraryName: string | undefined,
  onOpenDocument: SearchWorkbenchViewProps["onOpenDocument"],
) {
  const client = useQueryClient();
  const [returning] = useState(() => Boolean(comparisonReturn(client, libraryName)));
  const originalRouteQuery = useRef(initialQuery);
  const wb = useSearchWorkbench(
    returning && initialQuery === originalRouteQuery.current ? "排练厅" : initialQuery,
  );
  const waiting = useRef(returning);
  const initialResults = useRef(wb.passages);
  const [restored, setRestored] = useState<{ passageId: string; scene: string }>();

  useEffect(() => {
    if (!waiting.current) return;
    if (
      wb.query.trim() !== "排练厅" ||
      wb.error ||
      wb.cursorInvalidated ||
      wb.tutorialMode ||
      wb.scope !== "all"
    ) {
      waiting.current = false;
      consumeComparison(client, libraryName, []);
      return;
    }
    if (wb.loading || wb.passages === initialResults.current) return;
    waiting.current = false;
    const saved = consumeComparison(client, libraryName, wb.passages);
    if (!saved) return;
    if (saved.passagesOnly) wb.setScope("passages");
    wb.selectPassage(saved.passageId);
    setRestored({ passageId: saved.passageId, scene: saved.scene });
  }, [
    client,
    libraryName,
    wb.query,
    wb.error,
    wb.cursorInvalidated,
    wb.tutorialMode,
    wb.scope,
    wb.loading,
    wb.passages,
    wb.setScope,
    wb.selectPassage,
  ]);

  useEffect(() => {
    if (!restored) return;
    if (wb.activePassage?.passage_id !== restored.passageId) {
      setRestored(undefined);
      return;
    }
    document.getElementById("comparison-selected-passage")?.scrollIntoView({ block: "center" });
  }, [restored, wb.activePassage]);

  function openComparison(id: string, line?: number) {
    if (
      wb.activePassage &&
      wb.query.trim() === "排练厅" &&
      wb.debouncedQuery === "排练厅" &&
      !wb.tutorialMode
    ) {
      rememberComparison(client, libraryName, wb.activePassage, id, wb.scope === "passages");
    }
    onOpenDocument(id, line);
  }
  return { wb, restored, openComparison };
}

export function SearchWorkbenchView({
  initialQuery = "",
  libraryName,
  onOpenConcept,
  onOpenPendingConcept,
  onOpenDocument,
  onOpenZone,
}: SearchWorkbenchViewProps) {
  const { token } = theme.useToken();
  const { wb, restored, openComparison } = useComparisonNavigation(
    initialQuery,
    libraryName,
    onOpenDocument,
  );
  const hasActivePreview = Boolean(wb.activePassage || wb.activeConceptNode);

  useEffect(() => {
    if (!hasActivePreview) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (
        document.querySelector(
          ".ant-modal-root .ant-modal-wrap:not([style*='display: none']), .ant-popover:not(.ant-popover-hidden)",
        )
      ) {
        return;
      }
      wb.clearSelection();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasActivePreview, wb.clearSelection]);

  return (
    <div
      className="flex h-full min-h-0 flex-1 overflow-hidden"
      style={{ background: token.colorBgContainer }}
      data-testid="search-workbench-view"
    >
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div
          className="shrink-0 px-6 py-4"
          style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
        >
          <SemanticPageTitle title="搜索" />
          <div className="mx-auto flex w-full max-w-[920px] flex-wrap items-center gap-3">
            <div className="min-w-[260px] flex-1">
              <Input
                allowClear
                value={wb.query}
                onChange={(event) => wb.setQuery(event.target.value)}
                placeholder="输入关键词、编号或问题定位概念与原段…"
                prefix={<Search aria-hidden="true" style={{ color: token.colorTextQuaternary }} />}
                aria-label="搜索工作台输入框"
                data-testid="search-workbench-input"
              />
            </div>

            <Segmented<SearchScopeTab>
              value={wb.scope}
              onChange={(value) => wb.setScope(value)}
              options={[
                { label: "全部", value: "all" },
                { label: "文档", value: "documents" },
                { label: "原段", value: "passages" },
                { label: "概念", value: "concepts" },
              ]}
              data-testid="search-scope-segmented"
            />

            <Tooltip title="教程类原段排到最前，不做筛选" trigger={["hover", "focus"]}>
              <div className="flex items-center gap-2">
                <span className="micro" style={{ color: token.colorTextSecondary }}>
                  找教程
                </span>
                <Switch
                  size="small"
                  checked={wb.tutorialMode}
                  onChange={wb.setTutorialMode}
                  aria-label="找教程优先"
                  data-testid="search-tutorial-switch"
                />
              </div>
            </Tooltip>
          </div>
        </div>

        <SearchResultsList
          debouncedQuery={wb.debouncedQuery}
          scope={wb.scope}
          loading={wb.loading}
          loadingMore={wb.loadingMore}
          documentsLoadingMore={wb.documentsLoadingMore}
          conceptsLoadingMore={wb.conceptsLoadingMore}
          error={wb.error}
          cursorInvalidated={wb.cursorInvalidated}
          documents={wb.documents}
          documentsNextCursor={wb.documentsNextCursor}
          conceptNodes={wb.conceptNodes}
          conceptsNextCursor={wb.conceptsNextCursor}
          activeConceptId={wb.activeConceptNode?.id ?? null}
          activePassageId={wb.activePassage?.passage_id ?? null}
          expandedConceptIds={wb.expandedConceptIds}
          passages={wb.passages}
          nextCursor={wb.nextCursor}
          onRefresh={wb.refresh}
          onSelectConcept={wb.setSelectedConceptId}
          onSelectPassage={wb.selectPassage}
          onToggleConceptExpand={wb.toggleConceptExpand}
          onOpenConcept={onOpenConcept}
          onOpenDocument={onOpenDocument}
          onLoadMore={wb.handleLoadMore}
          onLoadMoreDocuments={wb.handleLoadMoreDocuments}
          onLoadMoreConcepts={wb.handleLoadMoreConcepts}
        />
      </div>

      {wb.activePassage ? (
        <SearchPassagePreviewPanel
          key={wb.activePassage.passage_id}
          passage={wb.activePassage}
          restoreScene={restored?.scene}
          onOpenComparison={openComparison}
          libraryName={libraryName}
          onClose={wb.clearSelection}
          onOpenDocument={onOpenDocument}
          onOpenConcept={onOpenConcept}
          onOpenPendingConcept={onOpenPendingConcept}
          onOpenZone={onOpenZone}
        />
      ) : wb.activeConceptNode ? (
        <SearchConceptPreviewPanel
          concept={wb.activeConceptNode}
          detail={wb.conceptDetail}
          conceptTypeLabelByKey={wb.conceptTypeLabelByKey}
          loading={wb.conceptDetailLoading}
          onClose={wb.clearSelection}
          onOpenConcept={onOpenConcept}
        />
      ) : null}
    </div>
  );
}
