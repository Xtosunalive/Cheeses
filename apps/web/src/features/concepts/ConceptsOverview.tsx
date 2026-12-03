import { ConceptStatusBadge } from "@/components/shell/StatusBadge";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { BookOutlined, PlusOutlined, SearchOutlined, TagOutlined } from "@ant-design/icons";
import type { ConceptCard, ConceptStatusFilter } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Empty, Input, Select, Spin, Tabs, Tag, theme } from "antd";
import { useState } from "react";
import type { CSSProperties } from "react";

export interface ConceptsOverviewProps {
  onOpenCertified: (conceptId: string) => void;
  onOpenPending: (pendingKey: string) => void;
  onOpenCreateConcept: () => void;
  /** Initial list filters restored from the hash query (AC-R5-04 origin memory). */
  initialFilters?: { status?: ConceptStatusFilter; tag?: string; q?: string };
  /** Writes filter changes back so they persist in the hash query. */
  onFiltersChange?: (filters: { status: ConceptStatusFilter; tag: string; q: string }) => void;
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
  const { token } = theme.useToken();
  const isInvalid = card.format_status === "invalid";
  const isPending = card.certification === "pending";
  const shownTags = card.tags.slice(0, CARD_TAG_LIMIT);
  const hiddenTagCount = Math.max(0, card.tags.length - shownTags.length);

  const metricCellBorders = (index: number): CSSProperties =>
    index < 3
      ? {
          borderRight: `1px solid ${token.colorBorderSecondary}`,
        }
      : {};

  const metrics = [
    { label: "核心要点", caption: "要点", value: card.key_points_preview.length },
    { label: "自由属性", caption: "属性", value: card.properties_count },
    { label: "关联关系", caption: "关系", value: card.relations_count },
    { label: "来源出处", caption: "出处", value: card.evidence_count },
  ];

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
            <div className="flex min-w-0 items-center gap-2">
              <BookOutlined
                className="shrink-0"
                style={{ color: token.colorTextTertiary }}
                aria-hidden="true"
              />
              <h3 className="t-18 m-0 truncate font-semibold" style={{ color: token.colorText }}>
                {card.name}
              </h3>
            </div>
            {card.aliases.length > 0 ? (
              <div className="t-12 truncate pl-5" style={{ color: token.colorTextTertiary }}>
                别名：{card.aliases.join("、")}
              </div>
            ) : null}
          </div>

          <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
            {shownTags.length > 0 ? (
              <span className="mr-0.5 inline-flex items-center gap-1">
                <TagOutlined
                  style={{ color: token.colorTextTertiary, fontSize: 12 }}
                  aria-hidden="true"
                />
                {shownTags.map((tag) => (
                  <Tag key={tag} style={{ marginInlineEnd: 0 }}>
                    {tag}
                  </Tag>
                ))}
                {hiddenTagCount > 0 ? (
                  <span className="t-12 tabular-nums" style={{ color: token.colorTextTertiary }}>
                    +{hiddenTagCount}
                  </span>
                ) : null}
              </span>
            ) : null}
            {card.has_drifted_source ? (
              <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                来源有改动
              </Tag>
            ) : null}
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
                {card.format_error.line ? ` L${card.format_error.line}` : ""}
                {card.format_error.field ? `（字段：${card.format_error.field}）` : ""}：
                {card.format_error.message}
              </span>
            }
          />
        ) : isPending ? (
          <p className="t-12 m-0 line-clamp-2" style={{ color: token.colorTextSecondary }}>
            {card.first_evidence_path ? `出自 ${card.first_evidence_path} 摘录：` : "来源摘录："}
            {card.first_evidence_excerpt
              ? `「${card.first_evidence_excerpt}」`
              : "待补齐简介与要点"}
          </p>
        ) : (
          <div className="space-y-1.5">
            {card.summary ? (
              <p className="t-14 m-0" style={{ color: token.colorText }}>
                {card.summary}
              </p>
            ) : null}
            {card.key_points_preview.length > 0 ? (
              <ul className="m-0 list-none space-y-1 pl-0">
                {card.key_points_preview.slice(0, 3).map((point, idx) => (
                  <li
                    key={`${card.id}-preview-${idx}`}
                    className="t-12 flex items-start gap-2"
                    style={{ color: token.colorTextSecondary }}
                  >
                    <span
                      className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ background: token.colorPrimary }}
                    />
                    <span className="truncate">{point}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        )}

        {/* Bottom 4-column structured metrics strip (aligned to auto-ontology TermCard) */}
        <div
          className="grid grid-cols-2 overflow-hidden rounded-[8px] sm:grid-cols-4"
          style={{
            border: `1px solid ${token.colorBorderSecondary}`,
            background: token.colorFillQuaternary,
          }}
        >
          {metrics.map((metric, idx) => (
            <div key={metric.label} style={metricCellBorders(idx)}>
              <div
                className="t-12 px-3 py-1.5"
                style={{
                  color: token.colorTextTertiary,
                  borderBottom: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                {metric.label}
              </div>
              <div className="t-12 flex items-center justify-between px-3 py-2">
                <span style={{ color: token.colorTextSecondary }}>{metric.caption}</span>
                <span className="font-semibold tabular-nums" style={{ color: token.colorText }}>
                  {metric.value}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}

export function ConceptsOverview({
  onOpenCertified,
  onOpenPending,
  onOpenCreateConcept,
  initialFilters,
  onFiltersChange,
}: ConceptsOverviewProps) {
  const { token } = theme.useToken();
  const [status, setStatus] = useState<ConceptStatusFilter>(initialFilters?.status ?? "all");
  const [selectedTag, setSelectedTag] = useState(initialFilters?.tag ?? "");
  const [searchText, setSearchText] = useState(initialFilters?.q ?? "");

  const pushFilters = (next: {
    status: ConceptStatusFilter;
    tag: string;
    q: string;
  }) => {
    onFiltersChange?.(next);
  };

  const changeStatus = (next: ConceptStatusFilter) => {
    setStatus(next);
    pushFilters({ status: next, tag: selectedTag, q: searchText });
  };

  const changeTag = (next: string) => {
    setSelectedTag(next);
    pushFilters({ status, tag: next, q: searchText });
  };

  const changeSearchText = (next: string) => {
    setSearchText(next);
    pushFilters({ status, tag: selectedTag, q: next });
  };

  const resetFilters = () => {
    setStatus("all");
    setSelectedTag("");
    setSearchText("");
    pushFilters({ status: "all", tag: "", q: "" });
  };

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
      className="flex h-full min-h-0 flex-col"
      style={{ background: token.colorBgLayout }}
      data-testid="concepts-overview"
    >
      <div
        className="shrink-0 px-6 pt-3"
        style={{
          background: token.colorBgContainer,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <div className="mx-auto max-w-[960px] space-y-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="min-w-[220px] flex-1">
              <Input
                value={searchText}
                onChange={(e) => changeSearchText(e.target.value)}
                placeholder="搜索概念或别名"
                prefix={
                  <SearchOutlined style={{ color: token.colorTextTertiary }} aria-hidden="true" />
                }
                allowClear
                data-testid="concept-search-input"
              />
            </div>

            <Select<string>
              value={selectedTag}
              onChange={(val) => changeTag(val ?? "")}
              className="w-[168px]"
              placeholder="全部标签"
              options={[
                { value: "", label: "全部标签" },
                ...tags.map((tag) => ({ value: tag, label: tag })),
              ]}
              data-testid="concept-tag-filter"
            />

            <Button
              type="primary"
              icon={
                <span aria-hidden="true">
                  <PlusOutlined />
                </span>
              }
              onClick={onOpenCreateConcept}
              data-testid="btn-create-concept"
            >
              新建概念
            </Button>
          </div>

          <Tabs
            size="small"
            activeKey={status}
            onChange={(key) => changeStatus(key as ConceptStatusFilter)}
            tabBarStyle={{ marginBottom: 0 }}
            items={STATUS_TABS.map((tab) => ({
              key: tab.key,
              label: (
                <span data-testid={tab.testId} className="inline-flex items-center gap-1.5">
                  <span>{tab.label}</span>
                  <span className="t-12 tabular-nums" style={{ color: token.colorTextTertiary }}>
                    {counts[tab.key]}
                  </span>
                </span>
              ),
            }))}
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        <div className="mx-auto max-w-[960px] space-y-3">
          {listQuery.isLoading ? (
            <div className="flex justify-center py-12">
              <Spin />
            </div>
          ) : listQuery.isError ? (
            <Alert type="error" showIcon title="加载概念列表失败，请点击顶栏重试或重建索引。" />
          ) : items.length === 0 ? (
            <Card className="py-8">
              <Empty description="没有符合当前筛选条件的概念">
                {status !== "all" || selectedTag || searchText ? (
                  <Button size="small" onClick={resetFilters}>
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
