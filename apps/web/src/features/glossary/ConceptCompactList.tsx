import { resolveConceptCardKey } from "@/features/glossary/concept-card-content";
import { annotateDuplicateConceptNames } from "@/lib/concept-identity";
import type { ConceptCard, ConceptGroup } from "@cheeses/shared";
import { Typography, theme } from "antd";
import { useMemo } from "react";
import { ConceptCompactRow } from "./ConceptCompactRow";
import type { ConceptOverviewGroupBy } from "./concept-overview-layout";

export interface ConceptCompactListProps {
  groups: ConceptGroup[];
  groupBy: ConceptOverviewGroupBy;
  /** 归并建议已涉及的 pending_key（这些卡不在分节行里重复出现）。 */
  excludedPendingKeys: ReadonlySet<string>;
  onOpenCard: (card: ConceptCard) => void;
}

/**
 * 只读紧凑行列表（v1.2 ADR-068，格式异常页签）：按当前视角分节（节标题 = 组名 + 可见数），
 * 点行直进详情；可见数为 0 的分节不渲染。待确认候选的多选批量操作见
 * `PendingGroupList`（ADR-095：按分节隔离选择）。
 */
export function ConceptCompactList({
  groups,
  groupBy,
  excludedPendingKeys,
  onOpenCard,
}: ConceptCompactListProps) {
  const { token } = theme.useToken();

  const sections = useMemo(
    () =>
      groups
        .map((group) => ({
          ...group,
          items: annotateDuplicateConceptNames(group.items),
        }))
        .map((group) => ({
          group,
          visibleItems: group.items.filter(
            (card) =>
              !(
                card.certification === "pending" &&
                card.pending_key &&
                excludedPendingKeys.has(card.pending_key)
              ),
          ),
        }))
        .filter((section) => section.visibleItems.length > 0),
    [groups, excludedPendingKeys],
  );

  return (
    <div className="space-y-4" data-testid="concept-compact-list" data-group-by={groupBy}>
      {sections.map(({ group, visibleItems }) => (
        <section key={group.key}>
          <div className="mb-1.5 flex items-baseline gap-2">
            <Typography.Text type="secondary">{group.label}</Typography.Text>
            <span className="tabular-nums" style={{ color: token.colorTextQuaternary }}>
              {visibleItems.length}
            </span>
          </div>
          <div
            className="overflow-hidden rounded-[8px]"
            style={{
              border: `1px solid ${token.colorBorderSecondary}`,
              background: token.colorBgContainer,
            }}
          >
            {visibleItems.map((card, index) => (
              <ConceptCompactRow
                key={resolveConceptCardKey(card)}
                card={card}
                showDivider={index > 0}
                onOpen={() => onOpenCard(card)}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
