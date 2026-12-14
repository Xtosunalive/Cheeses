import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { useAuthorDisplay } from "@/lib/author-display";
import type { AppRoute } from "@/lib/router";
import type { SearchConceptHit, SearchDocumentHit, SearchResponse } from "@cheeses/shared";
import { Button, Input, List, Modal, Spin, theme } from "antd";
import { Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";

const SEARCH_DEBOUNCE_MS = 250;
const SEARCH_LIMIT = 20;

export interface GlobalSearchModalProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (route: AppRoute) => void;
}

interface SearchRow {
  key: string;
  kind: "concept" | "document";
  id: string;
  title: string;
  detailLine: string;
  /** v2.0 M18（R18）：命中对象归属作者 user_id（待确认候选/文档；certified 与无主为 null）。 */
  authorUserId: string | null;
  snippet: string;
  route: AppRoute;
}

function conceptRow(hit: SearchConceptHit): SearchRow {
  const route: AppRoute = hit.pending_key
    ? { view: "concept-pending", pendingKey: hit.pending_key }
    : { view: "concept-detail", conceptId: hit.id };
  const detailLine =
    hit.aliases.length > 0
      ? `别名：${hit.aliases.join("、")}`
      : hit.match_field !== "name" && hit.summary
        ? hit.summary
        : hit.certification === "pending"
          ? "待确认候选"
          : "";
  const snippet =
    hit.match_field === "name" && hit.summary.trim() ? hit.summary.trim() : hit.snippet;
  return {
    key: `concept-${hit.pending_key ?? hit.id}`,
    kind: "concept",
    id: hit.pending_key ?? hit.id,
    title: hit.name,
    detailLine,
    authorUserId: hit.owner_user_id ?? null,
    snippet,
    route,
  };
}

function documentRow(hit: SearchDocumentHit): SearchRow {
  const lineMatch = hit.locator ? /^L(\d+)$/i.exec(hit.locator) : null;
  const parsedLine = lineMatch?.[1] ? Number.parseInt(lineMatch[1], 10) : undefined;
  return {
    key: `document-${hit.id}`,
    kind: "document",
    id: hit.id,
    title: hit.title || hit.relative_path,
    detailLine: hit.locator ? `${hit.relative_path}（${hit.locator}）` : hit.relative_path,
    authorUserId: hit.author_user_id ?? null,
    snippet: hit.snippet,
    route: {
      view: "source-detail",
      documentId: hit.id,
      ...(parsedLine ? { line: parsedLine } : {}),
    },
  };
}

/**
 * Global floating ⌘K aggregated search (AC-R5-03). Native AntD Modal + Input + List
 * against the FTS5 read model; concept hits come first, document hits after.
 */
export function GlobalSearchModal({ open, onClose, onNavigate }: GlobalSearchModalProps) {
  const { token } = theme.useToken();
  const { displayAuthor } = useAuthorDisplay();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<unknown>(null);
  const [retryTick, setRetryTick] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setResults(null);
    setErrorText(null);
    setSearchError(null);
    setLoading(false);
    setActiveIndex(0);
  }, [open]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: retryTick 仅作重试触发器，不入读取集
  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      abortRef.current?.abort();
      setResults(null);
      setErrorText(null);
      setSearchError(null);
      setLoading(false);
      setActiveIndex(0);
      return;
    }
    setLoading(true);
    const timer = window.setTimeout(() => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      apiClient
        .search(trimmed, SEARCH_LIMIT, { signal: controller.signal })
        .then((res) => {
          if (controller.signal.aborted) return;
          setResults(res);
          setErrorText(null);
          setSearchError(null);
          setActiveIndex(0);
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          setResults(null);
          setSearchError(err);
          setErrorText(err instanceof Error ? err.message : "搜索失败，请重试。");
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query, open, retryTick]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const rows = useMemo<SearchRow[]>(() => {
    if (!results) return [];
    return [...results.concepts.map(conceptRow), ...results.documents.map(documentRow)];
  }, [results]);

  const conceptRows = useMemo<SearchRow[]>(
    () => rows.filter((row) => row.kind === "concept"),
    [rows],
  );
  const documentRows = useMemo<SearchRow[]>(
    () => rows.filter((row) => row.kind === "document"),
    [rows],
  );
  const conceptCount = conceptRows.length;

  const openRow = (row: SearchRow | undefined) => {
    if (!row) return;
    onClose();
    onNavigate(row.route);
  };

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((current) => (rows.length === 0 ? 0 : (current + 1) % rows.length));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((current) =>
        rows.length === 0 ? 0 : (current - 1 + rows.length) % rows.length,
      );
    } else if (event.key === "Enter") {
      event.preventDefault();
      openRow(rows[activeIndex]);
    }
  };

  const groupHeaderStyle: CSSProperties = {
    color: token.colorTextTertiary,
  };

  const LISTBOX_ID = "global-search-listbox";
  const CONCEPT_GROUP_ID = "global-search-group-concepts";
  const DOCUMENT_GROUP_ID = "global-search-group-documents";

  const renderItem = (row: SearchRow, flatIndex: number): ReactNode => {
    const isActive = flatIndex === activeIndex;
    // R18 消歧（剧本 21 ②）：同名命中逐行标注归属作者 `姓名（部门 · 角色）`，
    // 组织数据不可用时退化 null，绝不伪造部门/角色。
    const authorText = displayAuthor(row.authorUserId);
    return (
      // AntD List has no semantic option element; the combobox keyboard pattern
      // (AC-R5-03 / ADR-054③ ARIA) requires explicit role="option" rows with stable
      // ids for aria-activedescendant, hence the a11y overrides below.
      // biome-ignore lint/a11y/useSemanticElements: listbox option rows rendered by AntD List
      // biome-ignore lint/a11y/useFocusableInteractive: focus stays on the combobox input
      <List.Item
        role="option"
        id={`global-search-option-${flatIndex}`}
        aria-selected={isActive}
        tabIndex={0}
        onClick={() => openRow(row)}
        className="cursor-pointer"
        data-kind={row.kind}
        data-id={row.id}
        data-testid="global-search-item"
        style={{
          padding: "8px 12px",
          borderRadius: token.borderRadius,
          background: isActive ? token.colorPrimaryBg : undefined,
        }}
      >
        <div className="min-w-0 flex-1 space-y-0.5">
          {/* S-01: row type comes solely from the "概念（N）/文档（N）" group headers. */}
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate font-medium" style={{ color: token.colorText }}>
              {row.title}
            </span>
            <span className="truncate" style={{ color: token.colorTextTertiary }}>
              {row.detailLine}
            </span>
            {authorText ? (
              <span
                className="shrink-0"
                style={{ color: token.colorTextTertiary }}
                data-testid="global-search-item-author"
              >
                {authorText}
              </span>
            ) : null}
          </div>
          {row.snippet ? (
            <div className="truncate" style={{ color: token.colorTextSecondary }}>
              {row.snippet}
            </div>
          ) : null}
        </div>
      </List.Item>
    );
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      closable={false}
      width={640}
      style={{ top: 80 }}
      destroyOnHidden
      modalRender={(node) => <div data-testid="global-search-modal">{node}</div>}
    >
      <Input
        autoFocus
        size="large"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={handleInputKeyDown}
        placeholder="搜索概念、属性、文档…"
        prefix={<Search style={{ color: token.colorTextQuaternary }} aria-hidden="true" />}
        role="combobox"
        aria-expanded={rows.length > 0}
        aria-controls={LISTBOX_ID}
        aria-activedescendant={rows.length > 0 ? `global-search-option-${activeIndex}` : undefined}
        aria-label="全局搜索"
        data-testid="global-search-input"
      />

      <div className="mt-3" data-testid="global-search-results">
        {loading ? (
          <div className="flex items-center justify-center py-8">
            <Spin />
          </div>
        ) : errorText ? (
          <div data-testid="global-search-error">
            {/* AC-R7-07 诚实四态：请求失败就近重试，不伪装空结果 */}
            <QueryErrorState
              error={searchError ?? new Error(errorText)}
              onRetry={() => setRetryTick((tick) => tick + 1)}
              compact
            />
          </div>
        ) : rows.length === 0 ? (
          <div
            className="px-3 py-6 text-center"
            style={{ color: token.colorTextTertiary }}
            data-testid="global-search-empty"
          >
            {query.trim()
              ? "未找到匹配的概念或文档"
              : "输入关键词检索概念、别名、要点、自由属性与文档正文"}
          </div>
        ) : (
          // biome-ignore lint/a11y/useSemanticElements: listbox 容器服务于 combobox ARIA 模式
          // biome-ignore lint/a11y/useFocusableInteractive: 焦点由 combobox 输入框统一管理
          <div
            role="listbox"
            id={LISTBOX_ID}
            aria-label="搜索结果"
            className="max-h-[420px] overflow-y-auto"
            data-testid="global-search-listbox"
          >
            {conceptCount > 0 ? (
              // biome-ignore lint/a11y/useSemanticElements: ARIA group inside the combobox listbox pattern; fieldset would break the option structure
              <div role="group" aria-labelledby={CONCEPT_GROUP_ID}>
                <div
                  id={CONCEPT_GROUP_ID}
                  className="px-3 pt-1 pb-1 font-medium"
                  style={groupHeaderStyle}
                >
                  概念（{conceptCount}）
                </div>
                <List
                  dataSource={conceptRows}
                  renderItem={(row) => renderItem(row, rows.indexOf(row))}
                  split={false}
                />
              </div>
            ) : null}
            {documentRows.length > 0 ? (
              // biome-ignore lint/a11y/useSemanticElements: ARIA group inside the combobox listbox pattern; fieldset would break the option structure
              <div role="group" aria-labelledby={DOCUMENT_GROUP_ID}>
                <div
                  id={DOCUMENT_GROUP_ID}
                  className="px-3 pt-2 pb-1 font-medium"
                  style={groupHeaderStyle}
                >
                  文档（{documentRows.length}）
                </div>
                <List
                  dataSource={documentRows}
                  renderItem={(row) => renderItem(row, rows.indexOf(row))}
                  split={false}
                />
              </div>
            ) : null}
          </div>
        )}
      </div>

      <div
        className="mt-2 flex items-center justify-between gap-3"
        style={{ color: token.colorTextTertiary }}
        data-testid="global-search-footer-hint"
      >
        <div className="flex items-center gap-3">
          <span>↑↓ 选择</span>
          <span>Enter 打开</span>
          <span>Esc 关闭</span>
        </div>
        <Button
          type="link"
          size="small"
          aria-label="在搜索页查看全部"
          onClick={() => {
            const q = query.trim();
            onClose();
            onNavigate({ view: "search", ...(q ? { q } : {}) });
          }}
          data-testid="global-search-view-all"
        >
          全部
        </Button>
      </div>
    </Modal>
  );
}

/**
 * Window-level hotkey that opens the floating search from any view
 * (⌘K on macOS, Ctrl+K elsewhere). Rendered once by the app shell.
 */
export function useGlobalSearchHotkey(onOpen: () => void): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        onOpen();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onOpen]);
}
