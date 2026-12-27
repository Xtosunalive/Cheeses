import { ConceptStatusDot, PiiBadge } from "@/components/shell/StatusBadge";
import { formatLocalDateTime } from "@/lib/format-time";
import type { ConceptCard } from "@cheeses/shared";
import { Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { HTMLAttributes } from "react";
import { FreshnessDot } from "./FreshnessDot";
import { UNCLASSIFIED_LABEL, parseTimestamp } from "./concept-table-shared";

export interface BuildConceptTableColumnsParams {
  typeLabelByKey: ReadonlyMap<string, string>;
  resolvedDomainNames: ReadonlyMap<string, string>;
}

function ConceptNameCell({ record }: { record: ConceptCard }) {
  return (
    <div className="min-w-0 max-w-[260px]">
      <div className="flex items-center gap-1.5">
        <Typography.Text strong ellipsis={{ tooltip: record.name }}>
          {record.name}
        </Typography.Text>
        <FreshnessDot freshness={record.freshness} />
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
  );
}

function ConceptDomainsCell({
  record,
  domainNames,
}: {
  record: ConceptCard;
  domainNames: ReadonlyMap<string, string>;
}) {
  const ids =
    record.domain_ids && record.domain_ids.length > 0
      ? record.domain_ids
      : (record.suggested_domain_ids ?? []);
  if (ids.length === 0) {
    return <Typography.Text type="secondary">—</Typography.Text>;
  }
  const names = ids.map((id) => domainNames.get(id) ?? id);
  return (
    <Typography.Text
      type="secondary"
      className="block max-w-[150px] truncate!"
      ellipsis={{ tooltip: names.join("、") }}
    >
      {names.join("、")}
    </Typography.Text>
  );
}

function ConceptCountCell({ count }: { count: number }) {
  return (
    <Typography.Text type={count === 0 ? "secondary" : undefined} className="tabular-nums">
      {count}
    </Typography.Text>
  );
}

/** 构造概念库表格列定义（Cheeses Mono 紧凑表头、右对齐裸数字与零噪声状态点）。 */
export function buildConceptTableColumns({
  typeLabelByKey,
  resolvedDomainNames,
}: BuildConceptTableColumnsParams): ColumnsType<ConceptCard> {
  return [
    {
      title: "概念",
      dataIndex: "name",
      key: "name",
      render: (_name: string, record) => <ConceptNameCell record={record} />,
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
      render: (_ids: string[] | undefined, record) => (
        <ConceptDomainsCell record={record} domainNames={resolvedDomainNames} />
      ),
    },
    {
      title: "关系数",
      dataIndex: "relations_count",
      key: "relations_count",
      align: "right",
      width: 92,
      sorter: (a, b) => a.relations_count - b.relations_count,
      render: (count: number) => <ConceptCountCell count={count} />,
    },
    {
      title: "证据数",
      dataIndex: "evidence_count",
      key: "evidence_count",
      align: "right",
      width: 92,
      sorter: (a, b) => a.evidence_count - b.evidence_count,
      render: (count: number) => <ConceptCountCell count={count} />,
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
  ];
}

/** 分流打开已确认概念或待确认候选详情。 */
export function openConceptTableRow(
  card: ConceptCard,
  onOpenCertified: (conceptId: string) => void,
  onOpenPending?: (pendingKey: string) => void,
) {
  if (card.certification === "pending" && onOpenPending) {
    onOpenPending(card.pending_key ?? card.id);
    return;
  }
  onOpenCertified(card.id);
}

export type ConceptTableRowProps = HTMLAttributes<HTMLElement> & {
  "data-testid": string;
  "data-concept-id": string;
};

/** 构造表格行交互属性（点击与 Enter/Space 键盘直达概念详情）。 */
export function buildConceptTableRowProps(
  record: ConceptCard,
  onOpenRow: (card: ConceptCard) => void,
): ConceptTableRowProps {
  return {
    onClick: () => onOpenRow(record),
    onKeyDown: (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onOpenRow(record);
      }
    },
    tabIndex: 0,
    className: "cursor-pointer",
    "data-testid": "concept-table-row",
    "data-concept-id": record.id,
  };
}
