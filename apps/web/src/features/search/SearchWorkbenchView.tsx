import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { Input, Segmented, Switch, theme } from "antd";
import { Search } from "lucide-react";
import { PassageLinkCounterpartModal } from "./PassageLinkCounterpartModal";
import { SearchConceptPreviewPanel } from "./SearchConceptPreviewPanel";
import { SearchResultsList } from "./SearchResultsList";
import type { SearchScopeTab } from "./search-workbench-helpers";
import { useSearchWorkbench } from "./useSearchWorkbench";

export interface SearchWorkbenchViewProps {
  initialQuery?: string;
  onOpenConcept: (conceptId: string) => void;
  onOpenDocument: (documentId: string, lineNo?: number) => void;
}

export function SearchWorkbenchView({
  initialQuery = "",
  onOpenConcept,
  onOpenDocument,
}: SearchWorkbenchViewProps) {
  const { token } = theme.useToken();
  const wb = useSearchWorkbench(initialQuery);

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
                { label: "原段", value: "passages" },
                { label: "概念", value: "concepts" },
              ]}
              data-testid="search-scope-segmented"
            />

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
          </div>
        </div>

        <SearchResultsList
          debouncedQuery={wb.debouncedQuery}
          scope={wb.scope}
          loading={wb.loading}
          loadingMore={wb.loadingMore}
          error={wb.error}
          cursorInvalidated={wb.cursorInvalidated}
          conceptNodes={wb.conceptNodes}
          activeConceptId={wb.activeConceptNode?.id ?? null}
          expandedConceptIds={wb.expandedConceptIds}
          passages={wb.passages}
          nextCursor={wb.nextCursor}
          onRefresh={wb.refresh}
          onSelectConcept={wb.setSelectedConceptId}
          onToggleConceptExpand={wb.toggleConceptExpand}
          onOpenConcept={onOpenConcept}
          onMarkLink={wb.handleMarkLink}
          onUndoLink={wb.handleUndoLink}
          onOpenDocument={onOpenDocument}
          onLoadMore={wb.handleLoadMore}
        />
      </div>

      <SearchConceptPreviewPanel
        concept={wb.activeConceptNode}
        detail={wb.conceptDetail}
        loading={wb.conceptDetailLoading}
        onOpenConcept={onOpenConcept}
      />

      <PassageLinkCounterpartModal
        open={wb.pendingLinkRequest !== null}
        relationType={wb.pendingLinkRequest?.relationType ?? null}
        targetPassage={wb.pendingLinkRequest?.targetPassage ?? null}
        candidates={wb.pendingLinkRequest?.candidates ?? []}
        onCancel={wb.cancelPendingLink}
        onConfirm={wb.confirmPendingLink}
      />
    </div>
  );
}
