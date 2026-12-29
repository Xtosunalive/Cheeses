import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { annotateDuplicateConceptNames } from "@/lib/concept-identity";
import type { ConceptCard, ConceptTypeDef } from "@cheeses/shared";
import { Card, Select, Spin, Table, Typography, theme } from "antd";
import type { ColumnsType } from "antd/es/table";
import { type ReactNode, useMemo, useState } from "react";
import { ConceptEmptyState } from "./ConceptEmptyState";
import { useConceptTypesQuery } from "./ConceptTypeField";
import type { ConceptOverviewLocalGroupBy } from "./concept-overview-layout";
import {
  buildConceptTableColumns,
  buildConceptTableRowProps,
  openConceptTableRow,
} from "./concept-table-columns";
import {
  buildTableGroupSections,
  buildTypeFilterOptions,
  filterConceptsByType,
  useResolvedDomainNames,
} from "./concept-table-shared";

export interface ConceptTableViewProps {
  items: ReadonlyArray<ConceptCard>;
  conceptTypes?: ReadonlyArray<ConceptTypeDef>;
  domainNameById?: ReadonlyMap<string, string>;
  groupDimension?: ConceptOverviewLocalGroupBy;
  isLoading?: boolean;
  isError?: boolean;
  error?: unknown;
  onRetry?: () => void;
  onResetFilters?: () => void;
  emptyState?: ReactNode;
  onOpenCertified: (conceptId: string) => void;
  onOpenPending?: (pendingKey: string) => void;
}

function ConceptTableSurface({
  rows,
  keyPrefix,
  columns,
  onOpenRow,
}: {
  rows: ConceptCard[];
  keyPrefix: string;
  columns: ColumnsType<ConceptCard>;
  onOpenRow: (card: ConceptCard) => void;
}) {
  const { token } = theme.useToken();
  return (
    <div
      className="overflow-hidden rounded-[8px]"
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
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
        onRow={(record) => buildConceptTableRowProps(record, onOpenRow)}
      />
    </div>
  );
}

function ConceptTableGroupedList({
  sections,
  columns,
  onOpenRow,
}: {
  sections: ReturnType<typeof buildTableGroupSections>;
  columns: ColumnsType<ConceptCard>;
  onOpenRow: (card: ConceptCard) => void;
}) {
  return (
    <div className="space-y-4" data-testid="concept-table-grouped">
      {sections.map((section) => (
        <section key={section.key} data-testid={`concept-table-group-${section.key}`}>
          <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2">
            <Typography.Text strong>{section.label}</Typography.Text>
            <div className="flex flex-wrap items-center gap-3">
              <Typography.Text type="secondary" className="micro tabular-nums">
                概念 {section.summary.concept_count}
              </Typography.Text>
              <Typography.Text type="secondary" className="micro tabular-nums">
                关系 {section.summary.relation_count_total}
              </Typography.Text>
              <Typography.Text type="secondary" className="micro tabular-nums">
                证据 {section.summary.evidence_count_total}
              </Typography.Text>
            </div>
          </div>
          <ConceptTableSurface
            rows={section.items}
            keyPrefix={section.key}
            columns={columns}
            onOpenRow={onOpenRow}
          />
        </section>
      ))}
    </div>
  );
}

/**
 * 概念库只读表格汇总视图（v3.0 M24 / v3.13 Cheeses Mono 收敛）：
 * 复用胶囊状态/标签/域/关键词筛选，叠加按概念类型筛选与关系数/证据数/更新时间客户端排序；
 * 统一发丝线边框、紧凑行高与右对齐裸数字，点击行直达概念详情。
 */
export function ConceptTableView({
  items,
  conceptTypes: conceptTypesProp,
  domainNameById: domainNameByIdProp,
  groupDimension,
  isLoading = false,
  isError = false,
  error,
  onRetry,
  onResetFilters,
  emptyState,
  onOpenCertified,
  onOpenPending,
}: ConceptTableViewProps) {
  const [selectedType, setSelectedType] = useState<string | undefined>(undefined);
  const typesQuery = useConceptTypesQuery(conceptTypesProp === undefined);
  const conceptTypes = conceptTypesProp ?? typesQuery.data?.items ?? [];
  const resolvedDomainNames = useResolvedDomainNames(domainNameByIdProp);

  const typeLabelByKey = useMemo(
    () => new Map(conceptTypes.map((def) => [def.key, def.label])),
    [conceptTypes],
  );
  const typeFilterOptions = useMemo(
    () => buildTypeFilterOptions(conceptTypes, items),
    [conceptTypes, items],
  );
  const displayItems = useMemo(() => annotateDuplicateConceptNames(items), [items]);
  const filteredItems = useMemo(
    () => filterConceptsByType(displayItems, selectedType),
    [displayItems, selectedType],
  );
  const columns = useMemo(
    () => buildConceptTableColumns({ typeLabelByKey, resolvedDomainNames }),
    [typeLabelByKey, resolvedDomainNames],
  );
  const groupSections = useMemo(() => {
    if (!groupDimension) return null;
    return buildTableGroupSections(filteredItems, groupDimension, typeLabelByKey);
  }, [groupDimension, filteredItems, typeLabelByKey]);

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
  const handleOpenRow = (card: ConceptCard) =>
    openConceptTableRow(card, onOpenCertified, onOpenPending);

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
          className="micro tabular-nums"
          data-testid="concept-table-total"
        >
          {filteredItems.length}
        </Typography.Text>
      </div>

      {filteredItems.length === 0 ? (
        <Card className="py-8" data-testid="concept-table-empty">
          {selectedType ? (
            <ConceptEmptyState
              variant="filtered"
              onResetFilters={resetAll}
              resetButtonTestId="btn-reset-table-filters"
            />
          ) : (
            (emptyState ?? (
              <ConceptEmptyState
                variant="filtered"
                onResetFilters={onResetFilters ? resetAll : undefined}
              />
            ))
          )}
        </Card>
      ) : groupSections ? (
        <ConceptTableGroupedList
          sections={groupSections}
          columns={columns}
          onOpenRow={handleOpenRow}
        />
      ) : (
        <ConceptTableSurface
          rows={filteredItems}
          keyPrefix="all"
          columns={columns}
          onOpenRow={handleOpenRow}
        />
      )}
    </div>
  );
}
