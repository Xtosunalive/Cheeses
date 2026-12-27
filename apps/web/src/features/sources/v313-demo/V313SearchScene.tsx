import { Button, Empty, Input, Segmented, Switch, Tooltip, Typography, theme } from "antd";
import { ArrowUpRight, ChevronDown, ChevronRight, FileText, Search, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { type V313SearchHit, V313_SEARCH_HITS } from "./v313-demo-data";

type SearchScope = "all" | "document" | "passage" | "concept";

const SCOPE_OPTIONS: Array<{ label: string; value: SearchScope }> = [
  { label: "全部", value: "all" },
  { label: "文档", value: "document" },
  { label: "片段", value: "passage" },
  { label: "概念", value: "concept" },
];

function SearchHitCard({
  hit,
  selected,
  expanded,
  onSelect,
  onToggleSummary,
}: {
  hit: V313SearchHit;
  selected: boolean;
  expanded: boolean;
  onSelect: () => void;
  onToggleSummary: () => void;
}) {
  const { token } = theme.useToken();
  return (
    <article
      className="rounded-[10px] p-3.5 transition-colors"
      style={{
        background: selected ? token.colorFillQuaternary : token.colorBgContainer,
        border: `1px solid ${selected ? token.colorBorder : token.colorBorderSecondary}`,
      }}
      data-testid={`v313-search-hit-${hit.id}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={onSelect}
          className="flex min-w-0 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left"
        >
          <Typography.Text strong className="truncate">
            {hit.title}
          </Typography.Text>
          <span className="micro shrink-0" style={{ color: token.colorTextTertiary }}>
            {hit.dir}
          </span>
          <span className="micro shrink-0 tabular-nums" style={{ color: token.colorTextTertiary }}>
            {hit.lineRange}
          </span>
        </button>
        <span
          className="micro shrink-0 rounded px-1.5 py-0.5"
          style={{
            background: token.colorFillQuaternary,
            color: token.colorTextSecondary,
            border: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          {hit.matchLabel}
        </span>
      </div>

      <Typography.Paragraph
        className="mt-2 mb-0"
        style={{ color: token.colorTextSecondary }}
        ellipsis={{ rows: 2 }}
      >
        {hit.snippet}
      </Typography.Paragraph>

      <div className="mt-2.5 pt-2" style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleSummary();
          }}
          className="micro inline-flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 font-medium"
          style={{ color: token.colorText }}
          aria-expanded={expanded}
        >
          {expanded ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
          <Sparkles aria-hidden="true" />
          <span>AI 摘要</span>
        </button>
        {expanded ? (
          <div className="mt-2 space-y-1.5 pl-4">
            <Typography.Text className="micro block" style={{ color: token.colorText }}>
              {hit.summaryL0}
            </Typography.Text>
            <ul
              className="m-0 list-disc space-y-1 pl-4"
              style={{ color: token.colorTextSecondary }}
            >
              {hit.summaryL1.map((point) => (
                <li key={point} className="micro">
                  {point}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </article>
  );
}

function SearchPreviewPane({
  hit,
  onOpenDoc,
}: {
  hit: V313SearchHit | null;
  onOpenDoc: (docId: string) => void;
}) {
  const { token } = theme.useToken();
  const paneStyle = {
    background: token.colorBgContainer,
    borderLeft: `1px solid ${token.colorBorderSecondary}`,
  };
  if (!hit) {
    return (
      <aside className="flex w-[320px] shrink-0 items-center justify-center p-4" style={paneStyle}>
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="选择左侧条目查看原文摘录" />
      </aside>
    );
  }
  return (
    <aside
      className="flex w-[320px] shrink-0 flex-col overflow-y-auto p-4"
      style={paneStyle}
      data-testid="v313-search-preview"
    >
      <div className="flex items-start justify-between gap-2">
        <Typography.Title level={5} className="m-0">
          {hit.title}
        </Typography.Title>
        <span
          className="micro shrink-0 rounded px-1.5 py-0.5"
          style={{
            background: token.colorFillQuaternary,
            color: token.colorTextSecondary,
            border: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          {hit.matchLabel}
        </span>
      </div>

      <div
        className="mt-3 space-y-1.5 rounded-[8px] p-3"
        style={{
          background: token.colorBgLayout,
          border: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <div
          className="micro flex items-center gap-1.5"
          style={{ color: token.colorTextSecondary }}
        >
          <FileText aria-hidden="true" />
          <span className="truncate">{hit.docTitle}</span>
        </div>
        <div
          className="micro flex items-center justify-between"
          style={{ color: token.colorTextTertiary }}
        >
          <span>目录：{hit.dir}</span>
          <span className="tabular-nums">{hit.lineRange}</span>
        </div>
        <div className="micro" style={{ color: token.colorTextTertiary }}>
          更新时间：{hit.updatedAt}
        </div>
      </div>

      <div className="mt-4">
        <div className="micro mb-1.5 font-medium" style={{ color: token.colorTextTertiary }}>
          上下文完整段落
        </div>
        <div
          className="rounded-[8px] p-3"
          style={{
            background: token.colorBgContainer,
            border: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <Typography.Paragraph className="m-0" style={{ color: token.colorText }}>
            {hit.context}
          </Typography.Paragraph>
        </div>
      </div>

      <div className="mt-4">
        <div className="micro mb-1.5 font-medium" style={{ color: token.colorTextTertiary }}>
          出处元信息
        </div>
        <div
          className="micro space-y-1.5 rounded-[8px] p-3"
          style={{
            background: token.colorBgLayout,
            border: `1px solid ${token.colorBorderSecondary}`,
            color: token.colorTextSecondary,
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span style={{ color: token.colorTextTertiary }}>来源文档</span>
            <span className="truncate">{hit.docTitle}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span style={{ color: token.colorTextTertiary }}>定位范围</span>
            <span className="tabular-nums">{hit.lineRange}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span style={{ color: token.colorTextTertiary }}>匹配方式</span>
            <span>{hit.matchLabel}</span>
          </div>
        </div>
      </div>

      <div className="mt-auto pt-4">
        <Button
          type="primary"
          block
          icon={<ArrowUpRight aria-hidden="true" />}
          onClick={() => onOpenDoc("doc-hybrid")}
          data-testid="v313-search-open-doc"
        >
          查看原文
        </Button>
      </div>
    </aside>
  );
}

export function V313SearchScene({ onOpenDoc }: { onOpenDoc: (docId: string) => void }) {
  const { token } = theme.useToken();
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<SearchScope>("all");
  const [tutorialMode, setTutorialMode] = useState(false);
  const [selectedId, setSelectedId] = useState<string>(V313_SEARCH_HITS[0]?.id ?? "");
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({
    [V313_SEARCH_HITS[0]?.id ?? ""]: true,
  });

  const filteredHits = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = V313_SEARCH_HITS.filter((hit) => {
      if (scope !== "all" && hit.kind !== scope) return false;
      if (!q) return true;
      return [hit.title, hit.docTitle, hit.dir, hit.snippet, hit.summaryL0]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
    if (!tutorialMode) return list;
    return [...list].sort((a, b) => Number(b.kind === "passage") - Number(a.kind === "passage"));
  }, [query, scope, tutorialMode]);

  const activeHit = useMemo(
    () => filteredHits.find((item) => item.id === selectedId) ?? filteredHits[0] ?? null,
    [filteredHits, selectedId],
  );

  return (
    <div
      className="flex h-full min-h-0 w-full overflow-hidden"
      style={{ background: token.colorBgContainer }}
      data-testid="v313-search-scene"
    >
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div
          className="flex shrink-0 flex-wrap items-center gap-2.5 px-4 py-3"
          style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
        >
          <div className="min-w-[160px] flex-1">
            <Input
              allowClear
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索文档、片段或概念…"
              prefix={<Search aria-hidden="true" style={{ color: token.colorTextQuaternary }} />}
              style={{ minWidth: 160 }}
              aria-label="搜索内容"
            />
          </div>
          <Segmented<SearchScope>
            value={scope}
            onChange={setScope}
            options={SCOPE_OPTIONS}
            className="shrink-0"
          />
          <Tooltip title="优先展示实践教程类段落">
            <div className="flex shrink-0 items-center gap-2">
              <span className="micro" style={{ color: token.colorTextSecondary }}>
                找教程
              </span>
              <Switch
                size="small"
                checked={tutorialMode}
                onChange={setTutorialMode}
                aria-label="找教程"
              />
            </div>
          </Tooltip>
        </div>

        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-4">
          {filteredHits.length === 0 ? (
            <div className="py-12">
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无匹配检索结果" />
            </div>
          ) : (
            filteredHits.map((hit) => (
              <SearchHitCard
                key={hit.id}
                hit={hit}
                selected={activeHit?.id === hit.id}
                expanded={Boolean(expandedIds[hit.id])}
                onSelect={() => setSelectedId(hit.id)}
                onToggleSummary={() =>
                  setExpandedIds((prev) => ({ ...prev, [hit.id]: !prev[hit.id] }))
                }
              />
            ))
          )}
        </div>
      </div>

      <SearchPreviewPane hit={activeHit} onOpenDoc={onOpenDoc} />
    </div>
  );
}
