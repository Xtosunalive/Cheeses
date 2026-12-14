import { DetailSectionLabel } from "@/components/shell/DetailPrimitives";
import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { Button, Empty, Input, Segmented, Switch, theme } from "antd";
import { Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { SearchConceptCard } from "./SearchConceptCard";
import { SearchConceptPreviewPanel } from "./SearchConceptPreviewPanel";
import { SearchPassageCard } from "./SearchPassageCard";
import {
  MOCK_SEARCH_CONCEPTS,
  MOCK_SEARCH_PASSAGES_PAGE_1,
  MOCK_SEARCH_PASSAGES_PAGE_2,
  type PassageLinkKind,
  type SearchScopeTab,
} from "./mock-search-data";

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
  const [query, setQuery] = useState(initialQuery || "缓存雪崩");
  const [scope, setScope] = useState<SearchScopeTab>("all");
  const [tutorialMode, setTutorialMode] = useState(false);
  const [hasLoadedMore, setHasLoadedMore] = useState(false);
  const [selectedConceptId, setSelectedConceptId] = useState<string>(
    MOCK_SEARCH_CONCEPTS[0]?.id ?? "",
  );
  const [expandedConceptIds, setExpandedConceptIds] = useState<Record<string, boolean>>({
    "concept-cache-avalanche": true,
  });
  const [userMarks, setUserMarks] = useState<Record<string, PassageLinkKind>>({});

  useEffect(() => {
    if (initialQuery) {
      setQuery(initialQuery);
    }
  }, [initialQuery]);

  const normalizedQuery = query.trim().toLowerCase();

  const filteredConcepts = useMemo(() => {
    if (!normalizedQuery) return MOCK_SEARCH_CONCEPTS;
    return MOCK_SEARCH_CONCEPTS.filter(
      (item) =>
        item.name.toLowerCase().includes(normalizedQuery) ||
        item.summary.toLowerCase().includes(normalizedQuery) ||
        item.aliases.some((alias) => alias.toLowerCase().includes(normalizedQuery)) ||
        item.children.some((child) => child.name.toLowerCase().includes(normalizedQuery)),
    );
  }, [normalizedQuery]);

  const allPassages = useMemo(
    () =>
      hasLoadedMore
        ? [...MOCK_SEARCH_PASSAGES_PAGE_1, ...MOCK_SEARCH_PASSAGES_PAGE_2]
        : MOCK_SEARCH_PASSAGES_PAGE_1,
    [hasLoadedMore],
  );

  const filteredPassages = useMemo(() => {
    const matched = !normalizedQuery
      ? allPassages
      : allPassages.filter(
          (item) =>
            item.content.toLowerCase().includes(normalizedQuery) ||
            item.documentTitle.toLowerCase().includes(normalizedQuery) ||
            item.matchedTerms.some((term) => term.toLowerCase().includes(normalizedQuery)),
        );
    return [...matched].sort((a, b) => {
      if (tutorialMode) {
        if (a.isTutorialOrQuote !== b.isTutorialOrQuote) {
          return a.isTutorialOrQuote ? -1 : 1;
        }
      } else if (a.isTutorialOrQuote !== b.isTutorialOrQuote) {
        return a.isTutorialOrQuote ? 1 : -1;
      }
      if (a.matchMode !== b.matchMode) {
        return a.matchMode === "same_passage" ? -1 : 1;
      }
      return 0;
    });
  }, [allPassages, normalizedQuery, tutorialMode]);

  const showConcepts = scope === "all" || scope === "concepts";
  const showPassages = scope === "all" || scope === "passages";

  const activeConcept =
    filteredConcepts.find((item) => item.id === selectedConceptId) ?? filteredConcepts[0] ?? null;

  const isEmptyResult =
    (!showConcepts || filteredConcepts.length === 0) &&
    (!showPassages || filteredPassages.length === 0);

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
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="输入关键词、编号或问题定位概念与原段…"
                prefix={<Search aria-hidden="true" style={{ color: token.colorTextQuaternary }} />}
                aria-label="搜索工作台输入框"
                data-testid="search-workbench-input"
              />
            </div>

            <Segmented<SearchScopeTab>
              value={scope}
              onChange={(value) => setScope(value)}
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
                checked={tutorialMode}
                onChange={setTutorialMode}
                aria-label="找教程优先"
                data-testid="search-tutorial-switch"
              />
            </div>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          <div className="mx-auto w-full max-w-[920px] space-y-6 pb-8">
            {isEmptyResult ? (
              <div className="py-12">
                <Empty description="未找到匹配的概念或原段，可尝试更换关键词" />
              </div>
            ) : null}

            {showConcepts && filteredConcepts.length > 0 ? (
              <section className="space-y-3" data-testid="search-concepts-section">
                <DetailSectionLabel label="概念" meta={filteredConcepts.length} />
                <div className="space-y-2.5">
                  {filteredConcepts.map((concept) => (
                    <SearchConceptCard
                      key={concept.id}
                      concept={concept}
                      selected={activeConcept?.id === concept.id}
                      expanded={Boolean(expandedConceptIds[concept.id])}
                      onSelect={() => setSelectedConceptId(concept.id)}
                      onToggleExpand={() =>
                        setExpandedConceptIds((prev) => ({
                          ...prev,
                          [concept.id]: !prev[concept.id],
                        }))
                      }
                      onOpenConcept={onOpenConcept}
                    />
                  ))}
                </div>
              </section>
            ) : null}

            {showPassages && filteredPassages.length > 0 ? (
              <section className="space-y-3" data-testid="search-passages-section">
                <DetailSectionLabel label="原段" meta={filteredPassages.length} />
                <div className="space-y-3">
                  {filteredPassages.map((passage) => (
                    <SearchPassageCard
                      key={passage.id}
                      passage={passage}
                      userMark={userMarks[passage.id] ?? null}
                      onMarkLink={(passageId, kind) =>
                        setUserMarks((prev) => ({ ...prev, [passageId]: kind }))
                      }
                      onUndoMark={(passageId) =>
                        setUserMarks((prev) => {
                          const next = { ...prev };
                          delete next[passageId];
                          return next;
                        })
                      }
                      onOpenDocument={onOpenDocument}
                    />
                  ))}
                </div>

                {!hasLoadedMore ? (
                  <div className="flex justify-center pt-2">
                    <Button onClick={() => setHasLoadedMore(true)} data-testid="search-load-more">
                      加载更多
                    </Button>
                  </div>
                ) : (
                  <div
                    className="micro pt-2 text-center"
                    style={{ color: token.colorTextTertiary }}
                  >
                    已显示全部匹配原段
                  </div>
                )}
              </section>
            ) : null}
          </div>
        </div>
      </div>

      <SearchConceptPreviewPanel concept={activeConcept} onOpenConcept={onOpenConcept} />
    </div>
  );
}
