import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Field";
import { ConceptStatusBadge } from "@/components/ui/StatusBadge";
import { apiClient } from "@/lib/api-client";
import { cn } from "@/lib/cn";
import { queryKeys } from "@/lib/query-keys";
import type { ConceptCard, ConceptStatusFilter } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, Plus, Search } from "lucide-react";
import { useState } from "react";

export interface ConceptsOverviewProps {
  onOpenCertified: (conceptId: string) => void;
  onOpenPending: (pendingKey: string) => void;
  onOpenCreateConcept: () => void;
}

const STATUS_TABS: ReadonlyArray<{
  key: ConceptStatusFilter;
  label: string;
  testId: string;
}> = [
  { key: "all", label: "全部", testId: "concept-tab-all" },
  { key: "pending", label: "待确认", testId: "concept-tab-pending" },
  { key: "certified", label: "已确认", testId: "concept-tab-certified" },
  { key: "invalid", label: "格式异常", testId: "concept-tab-invalid" },
];

function ConceptCardItem({
  card,
  onClick,
}: {
  card: ConceptCard;
  onClick: () => void;
}) {
  const isInvalid = card.format_status === "invalid";
  const isPending = card.certification === "pending";

  return (
    <button
      type="button"
      onClick={onClick}
      data-testid="concept-card"
      data-concept-name={card.name}
      data-certification={card.certification}
      data-format-status={card.format_status}
      className="w-full text-left rounded-[10px] border-hairline bg-[var(--surface-elevated)] px-4 py-3.5 hover:border-[var(--border-strong)] hover:bg-[var(--surface-panel)] transition-colors duration-150 ease-out cursor-pointer space-y-2"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-baseline gap-2.5 flex-wrap min-w-0">
          <h3 className="t-16 font-semibold text-[var(--text-primary)]">{card.name}</h3>
          {card.aliases.length > 0 ? (
            <span className="t-12 text-[var(--text-muted)] truncate">
              别名：{card.aliases.join("、")}
            </span>
          ) : null}
        </div>
        <div className="shrink-0 flex items-center gap-1.5">
          {card.has_drifted_source ? <Badge tone="amber">来源有改动</Badge> : null}
          <ConceptStatusBadge
            certification={card.certification}
            formatStatus={card.format_status}
            testId="concept-card-status"
          />
        </div>
      </div>

      {isInvalid && card.format_error ? (
        <div
          className="flex items-start gap-2 rounded-[6px] px-2.5 py-2 t-12"
          style={{
            backgroundColor: "var(--red-2)",
            borderWidth: "0.5px",
            borderStyle: "solid",
            borderColor: "var(--red-6)",
            color: "var(--red-11)",
          }}
        >
          <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <span className="break-words">
            {card.format_error.file}
            {card.format_error.line ? ` 第 ${card.format_error.line} 行` : ""}
            {card.format_error.field ? `（字段：${card.format_error.field}）` : ""}：
            {card.format_error.message}
          </span>
        </div>
      ) : isPending ? (
        <p className="t-13 text-[var(--text-secondary)] line-clamp-2">
          {card.first_evidence_path ? `出自 ${card.first_evidence_path} 摘录：` : "来源摘录："}
          {card.first_evidence_excerpt ? `「${card.first_evidence_excerpt}」` : "待补齐简介与要点"}
        </p>
      ) : (
        <div className="space-y-1.5">
          {card.summary ? <p className="t-13 text-[var(--text-primary)]">{card.summary}</p> : null}
          {card.key_points_preview.length > 0 ? (
            <ul className="flex flex-wrap gap-x-4 gap-y-1">
              {card.key_points_preview.slice(0, 3).map((point, idx) => (
                <li
                  key={`${card.id}-preview-${idx}`}
                  className="flex items-center gap-1.5 t-12 text-[var(--text-secondary)] max-w-full"
                >
                  <span className="h-1 w-1 rounded-full bg-[var(--slate-8)] shrink-0" />
                  <span className="truncate">{point}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}

      <div className="flex items-center justify-between gap-3 pt-1">
        <div className="flex flex-wrap gap-1.5 min-w-0">
          {card.tags.map((tag) => (
            <Badge key={tag} tone="slate">
              {tag}
            </Badge>
          ))}
        </div>

        <div className="flex items-center gap-3 shrink-0 t-12 tabular-nums text-[var(--text-muted)]">
          <span>属性 {card.properties_count}</span>
          <span>关系 {card.relations_count}</span>
          <span>出处 {card.evidence_count}</span>
        </div>
      </div>
    </button>
  );
}

export function ConceptsOverview({
  onOpenCertified,
  onOpenPending,
  onOpenCreateConcept,
}: ConceptsOverviewProps) {
  const [status, setStatus] = useState<ConceptStatusFilter>("all");
  const [selectedTag, setSelectedTag] = useState("");
  const [searchText, setSearchText] = useState("");

  const queryParams = {
    status,
    tag: selectedTag || undefined,
    q: searchText.trim() || undefined,
  };

  const listQuery = useQuery({
    queryKey: queryKeys.concepts(queryParams),
    queryFn: () => apiClient.listConcepts(queryParams),
  });

  const counts = listQuery.data?.counts ?? { all: 0, pending: 0, certified: 0, invalid: 0 };
  const tags = listQuery.data?.tags ?? [];
  const items = listQuery.data?.items ?? [];

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-[var(--surface-canvas)]"
      data-testid="concepts-overview"
    >
      <div className="shrink-0 border-b-hairline bg-[var(--surface-panel)] px-6 py-3 space-y-2.5">
        <div className="mx-auto max-w-[920px] space-y-2.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
              <Input
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="搜索概念或别名"
                className="pl-8"
                data-testid="concept-search-input"
              />
            </div>

            <div
              className="inline-flex items-center rounded-[6px] border-hairline bg-[var(--surface-canvas)] p-0.5"
              role="tablist"
              aria-label="概念状态筛选"
            >
              {STATUS_TABS.map((tab) => {
                const active = status === tab.key;
                const count = counts[tab.key];
                return (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setStatus(tab.key)}
                    data-testid={tab.testId}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-[5px] px-2.5 py-1 t-12 font-medium transition-colors duration-150 ease-out cursor-pointer",
                      active
                        ? "bg-[var(--surface-elevated)] text-[var(--text-primary)] shadow-xs"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
                    )}
                  >
                    <span>{tab.label}</span>
                    <span
                      className={cn(
                        "tabular-nums",
                        active ? "text-[var(--accent-text)]" : "text-[var(--text-muted)]",
                      )}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>

            <Button
              variant="primary"
              size="md"
              onClick={onOpenCreateConcept}
              data-testid="btn-create-concept"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新建概念</span>
            </Button>
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="concept-tag-filter" className="t-12 text-[var(--text-muted)] shrink-0">
              标签筛选
            </label>
            <Select
              id="concept-tag-filter"
              value={selectedTag}
              onChange={(e) => setSelectedTag(e.target.value)}
              className="w-[180px] h-7 t-12"
              data-testid="concept-tag-filter"
            >
              <option value="">全部标签</option>
              {tags.map((tag) => (
                <option key={tag} value={tag}>
                  {tag}
                </option>
              ))}
            </Select>
          </div>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4">
        <div className="mx-auto max-w-[920px] space-y-2.5">
          {listQuery.isLoading ? (
            <div className="py-12 text-center t-13 text-[var(--text-muted)]">
              正在加载概念列表...
            </div>
          ) : listQuery.isError ? (
            <div
              className="rounded-[10px] p-4 t-13"
              style={{
                backgroundColor: "var(--red-2)",
                borderWidth: "0.5px",
                borderStyle: "solid",
                borderColor: "var(--red-6)",
                color: "var(--red-11)",
              }}
            >
              加载概念列表失败，请点击顶栏重试或重建索引。
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-[10px] border-hairline bg-[var(--surface-elevated)] py-12 px-4 text-center space-y-2">
              <p className="t-13 text-[var(--text-secondary)]">没有符合当前筛选条件的概念</p>
              {status !== "all" || selectedTag || searchText ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setStatus("all");
                    setSelectedTag("");
                    setSearchText("");
                  }}
                >
                  重置筛选
                </Button>
              ) : null}
            </div>
          ) : (
            items.map((card) => (
              <ConceptCardItem
                key={
                  card.certification === "pending"
                    ? `pending-${card.pending_key ?? card.id}`
                    : card.id
                }
                card={card}
                onClick={() => {
                  if (card.certification === "pending") {
                    onOpenPending(card.pending_key ?? card.id);
                  } else {
                    onOpenCertified(card.id);
                  }
                }}
              />
            ))
          )}
        </div>
      </div>
    </div>
  );
}
