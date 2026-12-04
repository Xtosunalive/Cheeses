import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { PlusOutlined, SearchOutlined } from "@ant-design/icons";
import type { ConceptCard, ConceptGroupBy, ConceptStatusFilter } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import {
  Button,
  Card,
  Collapse,
  Empty,
  Input,
  Segmented,
  Select,
  Spin,
  Tabs,
  Tag,
  Typography,
  theme,
} from "antd";
import { useMemo, useState } from "react";
import { ConceptCardItem } from "./ConceptCardItem";
import { SynonymClusterGroups } from "./SynonymClusterGroups";

export interface ConceptsOverviewProps {
  onOpenCertified: (conceptId: string) => void;
  onOpenPending: (pendingKey: string) => void;
  onOpenCreateConcept: () => void;
  /** Initial list filters restored from the hash query (AC-R5-04 origin memory). */
  initialFilters?: {
    status?: ConceptStatusFilter;
    tag?: string;
    groupBy?: ConceptGroupBy;
    q?: string;
  };
  /** Writes filter changes back so they persist in the hash query. */
  onFiltersChange?: (filters: {
    status: ConceptStatusFilter;
    tag: string;
    groupBy: ConceptGroupBy;
    q: string;
  }) => void;
}

const GROUP_BY_OPTIONS: Array<{ label: string; value: ConceptGroupBy }> = [
  { label: "平铺", value: "flat" },
  { label: "知识域", value: "domain" },
  { label: "目录", value: "dir" },
  { label: "文件", value: "file" },
];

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

/** 归并建议已涉及的 pending 卡不在下方列表重复呈现（闭包谓词供平铺与分组两条渲染链复用）。 */
function isPendingCardIncluded(excludedPendingKeys: ReadonlySet<string>) {
  return (card: ConceptCard): boolean =>
    !(
      card.certification === "pending" &&
      card.pending_key &&
      excludedPendingKeys.has(card.pending_key)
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
  const [groupBy, setGroupBy] = useState<ConceptGroupBy>(initialFilters?.groupBy ?? "flat");
  const [searchText, setSearchText] = useState(initialFilters?.q ?? "");

  const pushFilters = (next: {
    status: ConceptStatusFilter;
    tag: string;
    groupBy: ConceptGroupBy;
    q: string;
  }) => {
    onFiltersChange?.(next);
  };

  const changeStatus = (next: ConceptStatusFilter) => {
    setStatus(next);
    pushFilters({ status: next, tag: selectedTag, groupBy, q: searchText });
  };

  const changeTag = (next: string) => {
    setSelectedTag(next);
    pushFilters({ status, tag: next, groupBy, q: searchText });
  };

  const changeGroupBy = (next: ConceptGroupBy) => {
    setGroupBy(next);
    pushFilters({ status, tag: selectedTag, groupBy: next, q: searchText });
  };

  const changeSearchText = (next: string) => {
    setSearchText(next);
    pushFilters({ status, tag: selectedTag, groupBy, q: next });
  };

  const resetFilters = () => {
    setStatus("all");
    setSelectedTag("");
    setSearchText("");
    pushFilters({ status: "all", tag: "", groupBy, q: "" });
  };

  const queryParams = {
    status,
    tag: selectedTag || undefined,
    ...(groupBy !== "flat" ? { group_by: groupBy } : {}),
    q: searchText.trim() || undefined,
  };

  const listQuery = useQuery({
    queryKey: queryKeys.concepts(queryParams),
    queryFn: () => apiClient.listConcepts(queryParams),
  });

  const counts = listQuery.data?.counts ?? { all: 0, pending: 0, certified: 0, invalid: 0 };
  const tags = listQuery.data?.tags ?? [];
  const items = listQuery.data?.items ?? [];
  const groups = listQuery.data?.groups ?? [];
  // M9：待确认页签顶部的同义归并建议组（仅 status=pending 且存在建议时渲染）。
  const clusters = listQuery.data?.clusters ?? [];
  const showClusters = status === "pending" && clusters.length > 0;
  const excludedPendingKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const cluster of clusters) {
      keys.add(cluster.primary_key);
      for (const memberKey of cluster.member_pending_keys) {
        keys.add(memberKey);
      }
    }
    return keys;
  }, [clusters]);
  // 已被任一归并建议涉及的 pending 卡不再平铺重复呈现（主词为已确认概念时本就不在列表内）。
  const visibleItems = useMemo(
    () => items.filter(isPendingCardIncluded(excludedPendingKeys)),
    [items, excludedPendingKeys],
  );
  const showCrossDocBadge = groupBy === "dir" || groupBy === "file";
  const defaultExpandedGroupKeys =
    groups.length <= 8 ? groups.map((g) => g.key) : groups.slice(0, 3).map((g) => g.key);

  const openCard = (card: ConceptCard) => {
    if (card.certification === "pending") {
      onOpenPending(card.pending_key ?? card.id);
    } else {
      onOpenCertified(card.id);
    }
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      style={{ background: token.colorBgLayout }}
      data-testid="concepts-overview"
    >
      <SemanticPageTitle title="概念库" />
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
            tabBarExtraContent={{
              right: (
                <div className="pb-1.5" data-testid="concept-group-segmented">
                  <Segmented<ConceptGroupBy>
                    size="small"
                    value={groupBy}
                    onChange={(val) => changeGroupBy(val)}
                    options={GROUP_BY_OPTIONS}
                  />
                </div>
              ),
            }}
            items={STATUS_TABS.map((tab) => ({
              key: tab.key,
              label: (
                <span data-testid={tab.testId} className="inline-flex items-center gap-1.5">
                  <span>{tab.label}</span>
                  <span className="tabular-nums" style={{ color: token.colorTextTertiary }}>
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
            <Card size="small">
              {/* AC-R7-07 诚实四态：就近重试，绝不伪装空列表、不再误导「点击顶栏重试」 */}
              <QueryErrorState
                error={listQuery.error}
                onRetry={() => void listQuery.refetch()}
                compact
              />
            </Card>
          ) : (
            <>
              {showClusters ? (
                <SynonymClusterGroups
                  clusters={clusters}
                  items={items}
                  onOpenPending={onOpenPending}
                  onOpenConcept={onOpenCertified}
                />
              ) : null}
              {visibleItems.length === 0 ? (
                showClusters ? null : (
                  <Card className="py-8">
                    <Empty description="没有符合当前筛选条件的概念">
                      {status !== "all" || selectedTag || searchText ? (
                        <Button size="small" onClick={resetFilters}>
                          重置筛选
                        </Button>
                      ) : null}
                    </Empty>
                  </Card>
                )
              ) : groupBy !== "flat" && groups.length > 0 ? (
                <div data-testid="concept-groups-collapse" data-group-by={groupBy}>
                  <Collapse
                    key={`${groupBy}-${groups.map((g) => g.key).join("|")}`}
                    ghost
                    defaultActiveKey={defaultExpandedGroupKeys}
                    items={groups.map((group) => ({
                      key: group.key,
                      label: (
                        <div
                          className="flex min-w-0 items-center gap-2"
                          data-testid="concept-group-header"
                          data-group-key={group.key}
                        >
                          <span
                            className="truncate font-semibold"
                            style={{ color: token.colorText }}
                          >
                            {group.label}
                          </span>
                          <Tag className="tabular-nums" style={{ marginInlineEnd: 0 }}>
                            {group.count}
                          </Tag>
                        </div>
                      ),
                      children: (
                        <div className="space-y-3">
                          {group.items
                            .filter(isPendingCardIncluded(excludedPendingKeys))
                            .map((card) => (
                              <ConceptCardItem
                                key={`${group.key}-${
                                  card.certification === "pending"
                                    ? `pending-${card.pending_key ?? card.id}`
                                    : card.id
                                }`}
                                card={card}
                                showCrossDocBadge={showCrossDocBadge}
                                onClick={() => openCard(card)}
                              />
                            ))}
                        </div>
                      ),
                    }))}
                  />
                </div>
              ) : (
                visibleItems.map((card) => (
                  <ConceptCardItem
                    key={
                      card.certification === "pending"
                        ? `pending-${card.pending_key ?? card.id}`
                        : card.id
                    }
                    card={card}
                    onClick={() => openCard(card)}
                  />
                ))
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
