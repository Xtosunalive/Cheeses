import { DetailSectionLabel } from "@/components/shell/DetailPrimitives";
import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { apiClient } from "@/lib/api-client";
import { passagesApiClient } from "@/lib/api-client-passages";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type { PassageLinkRelationType, PassageRecord, SearchConceptHit } from "@cheeses/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Empty, Input, Segmented, Spin, Switch, theme } from "antd";
import { Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SearchConceptCard } from "./SearchConceptCard";
import { SearchConceptPreviewPanel } from "./SearchConceptPreviewPanel";
import { SearchPassageCard } from "./SearchPassageCard";
import {
  PASSAGE_LINK_RELATION_LABELS,
  type SearchScopeTab,
  buildPassageAnchor,
  hitToConceptDisplayNode,
} from "./search-workbench-helpers";

export interface SearchWorkbenchViewProps {
  initialQuery?: string;
  onOpenConcept: (conceptId: string) => void;
  onOpenDocument: (documentId: string, lineNo?: number) => void;
}

const PAGE_LIMIT = 20;

export function SearchWorkbenchView({
  initialQuery = "",
  onOpenConcept,
  onOpenDocument,
}: SearchWorkbenchViewProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const [query, setQuery] = useState(initialQuery);
  const [debouncedQuery, setDebouncedQuery] = useState(initialQuery.trim());
  const [scope, setScope] = useState<SearchScopeTab>("all");
  const [tutorialMode, setTutorialMode] = useState(false);
  const [selectedConceptId, setSelectedConceptId] = useState<string>("");
  const [expandedConceptIds, setExpandedConceptIds] = useState<Record<string, boolean>>({});

  const [concepts, setConcepts] = useState<SearchConceptHit[]>([]);
  const [passages, setPassages] = useState<PassageRecord[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [cursorInvalidated, setCursorInvalidated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (initialQuery) {
      setQuery(initialQuery);
      setDebouncedQuery(initialQuery.trim());
    }
  }, [initialQuery]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshTick 用于手工重查刷新
  useEffect(() => {
    if (!debouncedQuery) {
      abortRef.current?.abort();
      setConcepts([]);
      setPassages([]);
      setNextCursor(null);
      setCursorInvalidated(false);
      setError(null);
      setLoading(false);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);
    setCursorInvalidated(false);

    Promise.all([
      apiClient.search(debouncedQuery, PAGE_LIMIT, { signal: controller.signal }),
      passagesApiClient.searchPassages(
        { q: debouncedQuery, limit: PAGE_LIMIT, tutorial_mode: tutorialMode },
        { signal: controller.signal },
      ),
    ])
      .then(([searchRes, passageRes]) => {
        if (controller.signal.aborted) return;
        setConcepts(searchRes.concepts);
        setPassages(passageRes.items);
        setNextCursor(passageRes.next_cursor);
        setCursorInvalidated(Boolean(passageRes.cursor_invalidated));
        const firstConcept = searchRes.concepts[0];
        setSelectedConceptId((prev) =>
          searchRes.concepts.some((c) => (c.pending_key ?? c.id) === prev)
            ? prev
            : (firstConcept?.pending_key ?? firstConcept?.id ?? ""),
        );
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [debouncedQuery, tutorialMode, refreshTick]);

  const activeConceptHit = useMemo(
    () =>
      concepts.find((c) => (c.pending_key ?? c.id) === selectedConceptId) ?? concepts[0] ?? null,
    [concepts, selectedConceptId],
  );

  const selectedCertifiedId =
    activeConceptHit && !activeConceptHit.pending_key ? activeConceptHit.id : null;

  const conceptDetailQuery = useQuery({
    queryKey: queryKeys.conceptDetail(selectedCertifiedId ?? ""),
    queryFn: () => apiClient.getConceptDetail(selectedCertifiedId ?? ""),
    enabled: selectedCertifiedId !== null,
  });

  const conceptNodes = useMemo(
    () =>
      concepts.map((hit) =>
        hitToConceptDisplayNode(
          hit,
          hit.id === selectedCertifiedId ? (conceptDetailQuery.data ?? null) : null,
        ),
      ),
    [concepts, selectedCertifiedId, conceptDetailQuery.data],
  );

  const activeConceptNode =
    conceptNodes.find(
      (item) => item.id === (activeConceptHit?.pending_key ?? activeConceptHit?.id),
    ) ??
    conceptNodes[0] ??
    null;

  const handleLoadMore = useCallback(async () => {
    if (!debouncedQuery || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await passagesApiClient.searchPassages({
        q: debouncedQuery,
        limit: PAGE_LIMIT,
        cursor: nextCursor,
        tutorial_mode: tutorialMode,
      });
      if (res.cursor_invalidated) {
        setCursorInvalidated(true);
        setNextCursor(null);
        toast.warning("索引已更新或知识库已切换，请重新查询");
        return;
      }
      setPassages((prev) => {
        const seen = new Set(prev.map((p) => p.passage_id));
        return [...prev, ...res.items.filter((p) => !seen.has(p.passage_id))];
      });
      setNextCursor(res.next_cursor);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加载更多原段失败");
    } finally {
      setLoadingMore(false);
    }
  }, [debouncedQuery, nextCursor, loadingMore, tutorialMode]);

  const handleMarkLink = useCallback(
    async (passage: PassageRecord, relationType: PassageLinkRelationType) => {
      const counterpart = passages.find((p) => p.passage_id !== passage.passage_id);
      if (!counterpart) {
        toast.info("当前仅 1 条原段，需至少 2 条不同原段才可建立关联");
        return;
      }
      await passagesApiClient.createPassageLink({
        relation_type: relationType,
        source: buildPassageAnchor(counterpart),
        target: buildPassageAnchor(passage),
      });
      toast.success(`已标为${PASSAGE_LINK_RELATION_LABELS[relationType]}`);
      setRefreshTick((t) => t + 1);
      await queryClient.invalidateQueries({ queryKey: queryKeys.problemFiles });
    },
    [passages, queryClient],
  );

  const handleUndoLink = useCallback(
    async (linkId: string) => {
      await passagesApiClient.deletePassageLink(linkId);
      toast.success("已撤销关联");
      setRefreshTick((t) => t + 1);
      await queryClient.invalidateQueries({ queryKey: queryKeys.problemFiles });
    },
    [queryClient],
  );

  const showConcepts = scope === "all" || scope === "concepts";
  const showPassages = scope === "all" || scope === "passages";
  const isEmptyResult =
    Boolean(debouncedQuery) &&
    !loading &&
    !error &&
    (!showConcepts || conceptNodes.length === 0) &&
    (!showPassages || passages.length === 0);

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
            {cursorInvalidated ? (
              <Alert
                type="warning"
                showIcon
                message="索引已更新或知识库已切换，请重新查询。"
                action={
                  <Button size="small" onClick={() => setRefreshTick((t) => t + 1)}>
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
              <QueryErrorState error={error} onRetry={() => setRefreshTick((t) => t + 1)} compact />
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
                      selected={activeConceptNode?.id === concept.id}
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

            {!loading && !error && showPassages && passages.length > 0 ? (
              <section className="space-y-3" data-testid="search-passages-section">
                <DetailSectionLabel label="原段" meta={passages.length} />
                <div className="space-y-3">
                  {passages.map((passage) => (
                    <SearchPassageCard
                      key={passage.passage_id}
                      passage={passage}
                      canMarkLink={passages.length >= 2}
                      onMarkLink={handleMarkLink}
                      onUndoLink={handleUndoLink}
                      onOpenDocument={onOpenDocument}
                    />
                  ))}
                </div>

                {nextCursor ? (
                  <div className="flex justify-center pt-2">
                    <Button
                      loading={loadingMore}
                      onClick={() => void handleLoadMore()}
                      data-testid="search-load-more"
                    >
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

      <SearchConceptPreviewPanel
        concept={activeConceptNode}
        detail={conceptDetailQuery.data ?? null}
        loading={selectedCertifiedId !== null && conceptDetailQuery.isLoading}
        onOpenConcept={onOpenConcept}
      />
    </div>
  );
}
