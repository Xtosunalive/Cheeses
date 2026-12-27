import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { Input, Segmented, Switch, Tooltip, theme } from "antd";
import { Search } from "lucide-react";
import { useEffect } from "react";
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

export function SearchWorkbenchView({
  initialQuery = "",
  libraryName,
  onOpenConcept,
  onOpenPendingConcept,
  onOpenDocument,
  onOpenZone,
}: SearchWorkbenchViewProps) {
  const { token } = theme.useToken();
  const wb = useSearchWorkbench(initialQuery);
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
          <div
            className="mx-auto flex w-full max-w-[920px] flex-wrap items-center gap-2.5"
            data-testid="search-workbench-toolbar"
          >
            <div className="min-w-[240px] flex-1">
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

            <div
              className="flex max-w-full shrink-0 items-center gap-3"
              data-testid="search-workbench-controls"
            >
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
                <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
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
          passageDegradedReason={wb.passageDegradedReason}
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
