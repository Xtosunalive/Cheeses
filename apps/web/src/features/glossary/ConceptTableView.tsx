import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { ConceptStatusDot, PiiBadge } from "@/components/shell/StatusBadge";
import { apiClient } from "@/lib/api-client";
import { formatLocalDateTime } from "@/lib/format-time";
import { queryKeys } from "@/lib/query-keys";
import {
  type ConceptCard,
  type ConceptGroupSummariesResponse,
  type ConceptTypeDef,
  DEFAULT_DOMAIN_ID,
  DEFAULT_DOMAIN_NAME,
} from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Button, Card, Empty, Select, Spin, Table, Typography, theme } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useMemo, useState } from "react";
import {
  type ConceptOverviewLocalGroupBy,
  groupConceptCardsLocally,
} from "./concept-overview-layout";
import { UNCLASSIFIED_FILTER, UNCLASSIFIED_LABEL, parseTimestamp } from "./concept-table-shared";

export interface ConceptTableViewProps {
  items: ReadonlyArray<ConceptCard>;
  /** 可选已注册类型清单；省略时组件自行降级拉取。 */
  conceptTypes?: ReadonlyArray<ConceptTypeDef>;
  /** 可选知识域显示名映射；省略时组件自行降级拉取。 */
  domainNameById?: ReadonlyMap<string, string>;
  /** v3.1 M25：本地分组维度（type / lifecycle）；提供时按组分节并渲染组级汇总行。 */
  groupDimension?: ConceptOverviewLocalGroupBy;
  /** v3.1 M25：组级汇总服务端真值（组头概念数/关系数/证据数，裸数字）。 */
  groupSummaries?: ConceptGroupSummariesResponse;
  isLoading?: boolean;
  isError?: boolean;
  error?: unknown;
  onRetry?: () => void;
  hasActiveFilters?: boolean;
  onResetFilters?: () => void;
  onOpenCertified: (conceptId: string) => void;
  onOpenPending?: (pendingKey: string) => void;
}

/**
 * 概念库只读表格汇总视图（v3.0 M24 / 剧本 25）：
 * 复用胶囊状态/标签/域/关键词筛选，叠加按概念类型筛选与关系数/证据数/更新时间客户端排序；
 * 状态列沿用 8px 纯色状态灯（零彩底 Tag、不重复显示「已确认」文字），点击行直达概念详情。
 */
export function ConceptTableView({
  items,
  conceptTypes: conceptTypesProp,
  domainNameById: domainNameByIdProp,
  groupDimension,
  groupSummaries,
  isLoading = false,
  isError = false,
  error,
  onRetry,
  hasActiveFilters = false,
  onResetFilters,
  onOpenCertified,
  onOpenPending,
}: ConceptTableViewProps) {
  const { token } = theme.useToken();
  const [selectedType, setSelectedType] = useState<string | undefined>(undefined);

  const typesQuery = useQuery({
    queryKey: ["ontology-concept-types"],
    queryFn: async () => {
      if (typeof apiClient.listConceptTypes !== "function") {
        return { items: [], ontology_version: 1 };
      }
      try {
        return await apiClient.listConceptTypes();
      } catch {
        return { items: [], ontology_version: 1 };
      }
    },
    enabled: conceptTypesProp === undefined,
    staleTime: 30_000,
    retry: false,
  });

  const domainsQuery = useQuery({
    queryKey: queryKeys.domains,
    queryFn: async () => {
      if (typeof apiClient.listDomains !== "function") {
        return { domains: [], ontology_version: 1 };
      }
      try {
        return await apiClient.listDomains();
      } catch {
        return { domains: [], ontology_version: 1 };
      }
    },
    enabled: domainNameByIdProp === undefined || domainNameByIdProp.size === 0,
    staleTime: 30_000,
    retry: false,
  });

  const conceptTypes = conceptTypesProp ?? typesQuery.data?.items ?? [];

  const typeLabelByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const def of conceptTypes) {
      map.set(def.key, def.label);
    }
    return map;
  }, [conceptTypes]);

  const resolvedDomainNames = useMemo(() => {
    const map = new Map<string, string>();
    map.set(DEFAULT_DOMAIN_ID, DEFAULT_DOMAIN_NAME);
    for (const d of domainsQuery.data?.domains ?? []) {
      map.set(d.id, d.name);
    }
    if (domainNameByIdProp) {
      for (const [id, name] of domainNameByIdProp.entries()) {
        map.set(id, name);
      }
    }
    return map;
  }, [domainsQuery.data?.domains, domainNameByIdProp]);

  const typeFilterOptions = useMemo(() => {
    const options: Array<{ value: string; label: string }> = [];
    const seen = new Set<string>();
    for (const def of conceptTypes) {
      seen.add(def.key);
      options.push({ value: def.key, label: def.label });
    }
    for (const item of items) {
      if (item.type && !seen.has(item.type)) {
        seen.add(item.type);
        options.push({ value: item.type, label: item.type });
      }
    }
    options.push({ value: UNCLASSIFIED_FILTER, label: UNCLASSIFIED_LABEL });
    return options;
  }, [conceptTypes, items]);

  const filteredItems = useMemo(() => {
    if (!selectedType) return [...items];
    if (selectedType === UNCLASSIFIED_FILTER) {
      return items.filter((item) => !item.type);
    }
    return items.filter((item) => item.type === selectedType);
  }, [items, selectedType]);

  const openRow = (card: ConceptCard) => {
    if (card.certification === "pending" && onOpenPending) {
      onOpenPending(card.pending_key ?? card.id);
      return;
    }
    onOpenCertified(card.id);
  };

  const columns: ColumnsType<ConceptCard> = useMemo(
    () => [
      {
        title: "概念",
        dataIndex: "name",
        key: "name",
        render: (_name: string, record) => (
          <div className="min-w-0 max-w-[260px]">
            <div className="flex items-center gap-1.5">
              <Typography.Text strong ellipsis={{ tooltip: record.name }}>
                {record.name}
              </Typography.Text>
              {record.pii_tagged ? <PiiBadge /> : null}
            </div>
            {record.aliases.length > 0 ? (
              <Typography.Text
                type="secondary"
                className="micro block truncate!"
                ellipsis={{ tooltip: record.aliases.join("、") }}
              >
                {record.aliases.join("、")}
              </Typography.Text>
            ) : null}
          </div>
        ),
      },
      {
        title: "类型",
        dataIndex: "type",
        key: "type",
        width: 132,
        render: (typeKey: string | undefined) =>
          typeKey ? (
            <Typography.Text>{typeLabelByKey.get(typeKey) ?? typeKey}</Typography.Text>
          ) : (
            <Typography.Text type="secondary">{UNCLASSIFIED_LABEL}</Typography.Text>
          ),
      },
      {
        title: "知识域",
        dataIndex: "domain_ids",
        key: "domain_ids",
        width: 160,
        render: (_ids: string[] | undefined, record) => {
          const ids =
            record.domain_ids && record.domain_ids.length > 0
              ? record.domain_ids
              : (record.suggested_domain_ids ?? []);
          if (ids.length === 0) {
            return <Typography.Text type="secondary">—</Typography.Text>;
          }
          const names = ids.map((id) => resolvedDomainNames.get(id) ?? id);
          return (
            <Typography.Text
              type="secondary"
              className="block max-w-[150px] truncate!"
              ellipsis={{ tooltip: names.join("、") }}
            >
              {names.join("、")}
            </Typography.Text>
          );
        },
      },
      {
        title: "关系数",
        dataIndex: "relations_count",
        key: "relations_count",
        align: "right",
        width: 92,
        sorter: (a, b) => a.relations_count - b.relations_count,
        render: (count: number) => <span className="tabular-nums">{count}</span>,
      },
      {
        title: "证据数",
        dataIndex: "evidence_count",
        key: "evidence_count",
        align: "right",
        width: 92,
        sorter: (a, b) => a.evidence_count - b.evidence_count,
        render: (count: number) => <span className="tabular-nums">{count}</span>,
      },
      {
        title: "更新时间",
        dataIndex: "updated_at",
        key: "updated_at",
        width: 152,
        sorter: (a, b) => parseTimestamp(a.updated_at) - parseTimestamp(b.updated_at),
        render: (updatedAt: string | undefined) => {
          const formatted = formatLocalDateTime(updatedAt);
          return (
            <Typography.Text type="secondary" className="tabular-nums">
              {formatted || "—"}
            </Typography.Text>
          );
        },
      },
      {
        title: "状态",
        key: "status",
        align: "center",
        width: 64,
        render: (_val: unknown, record) => (
          <ConceptStatusDot
            certification={record.certification}
            formatStatus={record.format_status}
            testId="concept-table-status-dot"
          />
        ),
      },
    ],
    [resolvedDomainNames, typeLabelByKey],
  );

  // v3.1 M25：本地分组维度的组级汇总行——组头概念数/关系数/证据数以服务端
  // `summarizeConceptGroupCounts` 真值渲染（裸数字）；与概念列表同判定谓词
  // （有效域成员口径），差异仅在服务端汇总不含待确认候选、本地成员归组含之。
  // （hooks 必须在早退分支之前无条件调用，守 React hook 顺序）
  const groupSections = useMemo(() => {
    if (!groupDimension) return null;
    const summaries =
      groupDimension === "type"
        ? (groupSummaries?.by_type ?? [])
        : (groupSummaries?.by_lifecycle ?? []);
    const summaryByKey = new Map(summaries.map((s) => [s.group_key, s]));
    return groupConceptCardsLocally(filteredItems, groupDimension, typeLabelByKey).map((group) => ({
      ...group,
      summary: summaryByKey.get(group.key),
    }));
  }, [groupDimension, groupSummaries, filteredItems, typeLabelByKey]);

  if (isLoading) {
    return (
      <div className="flex justify-center py-12" data-testid="concept-table-loading">
        <Spin />
      </div>
    );
  }

  if (isError) {
    return (
      <Card size="small" data-testid="concept-table-error">
        <QueryErrorState error={error} onRetry={onRetry ?? (() => undefined)} compact />
      </Card>
    );
  }

  const resetAll = () => {
    setSelectedType(undefined);
    onResetFilters?.();
  };

  const renderTable = (rows: ConceptCard[], keyPrefix: string) => (
    <div
      className="overflow-hidden rounded-lg"
      style={{ border: `1px solid ${token.colorBorderSecondary}` }}
    >
      <Table<ConceptCard>
        size="small"
        rowKey={(record) =>
          `${keyPrefix}:${record.certification}:${record.pending_key ?? record.id}`
        }
        columns={columns}
        dataSource={rows}
        scroll={{ x: "max-content" }}
        pagination={rows.length > 20 ? { pageSize: 20, showSizeChanger: false } : false}
        onRow={(record) => ({
          onClick: () => openRow(record),
          onKeyDown: (event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              openRow(record);
            }
          },
          tabIndex: 0,
          className: "cursor-pointer",
          "data-testid": "concept-table-row",
          "data-concept-id": record.id,
        })}
      />
    </div>
  );

  return (
    <div className="space-y-3" data-testid="concept-table-view">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Select<string>
          size="small"
          allowClear
          value={selectedType}
          onChange={(val) => setSelectedType(val ?? undefined)}
          placeholder="全部类型"
          options={typeFilterOptions}
          className="min-w-[140px]"
          popupMatchSelectWidth={false}
          aria-label="按类型筛选"
          data-testid="concept-table-type-filter"
        />
        <Typography.Text
          type="secondary"
          className="tabular-nums"
          data-testid="concept-table-total"
        >
          {filteredItems.length}
        </Typography.Text>
      </div>

      {filteredItems.length === 0 ? (
        <Card className="py-8" data-testid="concept-table-empty">
          <Empty description="没有符合当前筛选条件的概念">
            {selectedType || hasActiveFilters ? (
              <Button size="small" onClick={resetAll} data-testid="btn-reset-table-filters">
                重置筛选
              </Button>
            ) : null}
          </Empty>
        </Card>
      ) : groupSections ? (
        <div className="space-y-4" data-testid="concept-table-grouped">
          {groupSections.map((section) => (
            <section key={section.key} data-testid={`concept-table-group-${section.key}`}>
              <div className="mb-1.5 flex flex-wrap items-baseline gap-3">
                <Typography.Text strong>{section.label}</Typography.Text>
                <Typography.Text type="secondary" className="tabular-nums">
                  概念 {section.summary?.concept_count ?? section.count}
                </Typography.Text>
                <Typography.Text type="secondary" className="tabular-nums">
                  关系 {section.summary?.relation_count_total ?? 0}
                </Typography.Text>
                <Typography.Text type="secondary" className="tabular-nums">
                  证据 {section.summary?.evidence_count_total ?? 0}
                </Typography.Text>
              </div>
              {renderTable(section.items, section.key)}
            </section>
          ))}
        </div>
      ) : (
        renderTable(filteredItems, "all")
      )}
    </div>
  );
}
