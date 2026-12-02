import { Badge } from "@/components/ui/Badge";
import { Select } from "@/components/ui/Field";
import { ConceptStatusBadge } from "@/components/ui/StatusBadge";
import { apiClient } from "@/lib/api-client";
import { cn } from "@/lib/cn";
import { queryKeys } from "@/lib/query-keys";
import { BookOutlined, PlusOutlined, SearchOutlined, TagOutlined } from "@ant-design/icons";
import type { ConceptCard, ConceptStatusFilter } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Empty, Input, Spin, Tag } from "antd";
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

const CARD_TAG_LIMIT = 3;

function ConceptCardItem({
  card,
  onClick,
}: {
  card: ConceptCard;
  onClick: () => void;
}) {
  const isInvalid = card.format_status === "invalid";
  const isPending = card.certification === "pending";
  const shownTags = card.tags.slice(0, CARD_TAG_LIMIT);
  const hiddenTagCount = Math.max(0, card.tags.length - shownTags.length);

  return (
    <Card
      hoverable
      size="small"
      onClick={onClick}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onClick();
        }
      }}
      data-testid="concept-card"
      data-concept-name={card.name}
      data-certification={card.certification}
      data-format-status={card.format_status}
      styles={{ body: { padding: "16px 18px" } }}
      className="cursor-pointer"
    >
      <div className="space-y-3">
        {/* Card header: aligned to auto-ontology TermCard */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-2 min-w-0">
              <BookOutlined className="text-[14px] text-[var(--text-muted)] shrink-0" />
              <h3 className="t-16 font-semibold text-[var(--text-primary)] truncate m-0">
                {card.name}
              </h3>
            </div>
            {card.aliases.length > 0 ? (
              <div className="t-12 text-[var(--text-muted)] truncate pl-5">
                别名：{card.aliases.join("、")}
              </div>
            ) : null}
          </div>

          <div className="shrink-0 flex flex-wrap items-center justify-end gap-1.5">
            {shownTags.length > 0 ? (
              <span className="inline-flex items-center gap-1 mr-0.5">
                <TagOutlined className="text-[12px] text-[var(--text-muted)]" />
                {shownTags.map((tag) => (
                  <Tag key={tag} style={{ marginInlineEnd: 0 }}>
                    {tag}
                  </Tag>
                ))}
                {hiddenTagCount > 0 ? (
                  <span className="t-12 text-[var(--text-muted)] tabular-nums">
                    +{hiddenTagCount}
                  </span>
                ) : null}
              </span>
            ) : null}
            {card.has_drifted_source ? <Badge tone="amber">来源有改动</Badge> : null}
            <ConceptStatusBadge
              certification={card.certification}
              formatStatus={card.format_status}
              testId="concept-card-status"
            />
          </div>
        </div>

        {/* Body: format error / pending excerpt / certified summary + key points */}
        {isInvalid && card.format_error ? (
          <Alert
            type="error"
            showIcon
            title={
              <span className="t-12 break-words">
                {card.format_error.file}
                {card.format_error.line ? ` 第 ${card.format_error.line} 行` : ""}
                {card.format_error.field ? `（字段：${card.format_error.field}）` : ""}：
                {card.format_error.message}
              </span>
            }
          />
        ) : isPending ? (
          <p className="t-13 text-[var(--text-secondary)] line-clamp-2 m-0">
            {card.first_evidence_path ? `出自 ${card.first_evidence_path} 摘录：` : "来源摘录："}
            {card.first_evidence_excerpt
              ? `「${card.first_evidence_excerpt}」`
              : "待补齐简介与要点"}
          </p>
        ) : (
          <div className="space-y-1.5">
            {card.summary ? (
              <p className="t-13 text-[var(--text-primary)] m-0 leading-relaxed">{card.summary}</p>
            ) : null}
            {card.key_points_preview.length > 0 ? (
              <ul className="space-y-1 m-0 pl-0 list-none">
                {card.key_points_preview.slice(0, 3).map((point, idx) => (
                  <li
                    key={`${card.id}-preview-${idx}`}
                    className="flex items-start gap-2 t-12 text-[var(--text-secondary)]"
                  >
                    <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-[var(--indigo-9)] shrink-0" />
                    <span className="truncate">{point}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        )}

        {/* Bottom 4-column structured metrics strip (aligned to auto-ontology TermCard) */}
        <div className="grid grid-cols-2 sm:grid-cols-4 overflow-hidden rounded-[8px] border-hairline bg-[var(--surface-panel)]">
          <div className="border-r border-b sm:border-b-0 border-[var(--border-hairline)]">
            <div className="border-b-hairline px-3 py-1.5 t-12 text-[var(--text-muted)]">
              核心要点
            </div>
            <div className="flex items-center justify-between px-3 py-2 t-12">
              <span className="text-[var(--text-secondary)]">要点</span>
              <span className="font-semibold tabular-nums text-[var(--text-primary)]">
                {card.key_points_preview.length}
              </span>
            </div>
          </div>

          <div className="sm:border-r border-b sm:border-b-0 border-[var(--border-hairline)]">
            <div className="border-b-hairline px-3 py-1.5 t-12 text-[var(--text-muted)]">
              自由属性
            </div>
            <div className="flex items-center justify-between px-3 py-2 t-12">
              <span className="text-[var(--text-secondary)]">属性</span>
              <span className="font-semibold tabular-nums text-[var(--text-primary)]">
                {card.properties_count}
              </span>
            </div>
          </div>

          <div className="border-r border-[var(--border-hairline)]">
            <div className="border-b-hairline px-3 py-1.5 t-12 text-[var(--text-muted)]">
              关联关系
            </div>
            <div className="flex items-center justify-between px-3 py-2 t-12">
              <span className="text-[var(--text-secondary)]">关系</span>
              <span className="font-semibold tabular-nums text-[var(--text-primary)]">
                {card.relations_count}
              </span>
            </div>
          </div>

          <div>
            <div className="border-b-hairline px-3 py-1.5 t-12 text-[var(--text-muted)]">
              来源出处
            </div>
            <div className="flex items-center justify-between px-3 py-2 t-12">
              <span className="text-[var(--text-secondary)]">出处</span>
              <span className="font-semibold tabular-nums text-[var(--text-primary)]">
                {card.evidence_count}
              </span>
            </div>
          </div>
        </div>
      </div>
    </Card>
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
        <div className="mx-auto max-w-[960px] space-y-2.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex-1 min-w-[220px]">
              <Input
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="搜索概念或别名"
                prefix={<SearchOutlined className="text-[var(--text-muted)]" />}
                allowClear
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
                      "inline-flex items-center gap-1.5 rounded-[5px] px-2.5 py-1 t-12 font-medium transition-colors duration-150 ease-out cursor-pointer border-0",
                      active
                        ? "bg-[var(--surface-elevated)] text-[var(--text-primary)] shadow-xs"
                        : "bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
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
              type="primary"
              icon={<PlusOutlined />}
              onClick={onOpenCreateConcept}
              data-testid="btn-create-concept"
            >
              新建概念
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
        <div className="mx-auto max-w-[960px] space-y-3">
          {listQuery.isLoading ? (
            <div className="py-12 flex justify-center">
              <Spin />
            </div>
          ) : listQuery.isError ? (
            <Alert type="error" showIcon title="加载概念列表失败，请点击顶栏重试或重建索引。" />
          ) : items.length === 0 ? (
            <Card className="py-8">
              <Empty description="没有符合当前筛选条件的概念">
                {status !== "all" || selectedTag || searchText ? (
                  <Button
                    size="small"
                    onClick={() => {
                      setStatus("all");
                      setSelectedTag("");
                      setSearchText("");
                    }}
                  >
                    重置筛选
                  </Button>
                ) : null}
              </Empty>
            </Card>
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
