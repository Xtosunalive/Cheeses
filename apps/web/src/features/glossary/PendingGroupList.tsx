import type { ConceptCard, ConceptGroup } from "@cheeses/shared";
import { useMemo } from "react";
import { PendingGroupSection } from "./PendingGroupSection";

export interface PendingGroupListProps {
  groups: ConceptGroup[];
  /** 归并建议已涉及的 pending_key（这些卡不在分节行里重复出现）。 */
  excludedPendingKeys: ReadonlySet<string>;
  /** 每个候选分节内再分「可直接确认 / 需先补全」两段（「待我处理」专属视图）。 */
  splitByReadiness?: boolean;
  onOpenCard: (card: ConceptCard) => void;
}

/**
 * 待确认候选分组列表（v1.4 `M14c` 批量操作 → v2.0 `ADR-095` 按分节隔离）：
 * 按当前视角分节渲染 `PendingGroupSection`，每个分节自带本组全选与批量确认 / 批量忽略；
 * 没有待确认候选时不渲染（空态由宿主呈现）。
 */
export function PendingGroupList({
  groups,
  excludedPendingKeys,
  splitByReadiness = false,
  onOpenCard,
}: PendingGroupListProps) {
  const sections = useMemo(
    () =>
      groups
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
        .filter((section) => section.visibleItems.some((card) => card.certification === "pending")),
    [groups, excludedPendingKeys],
  );

  if (sections.length === 0) {
    return null;
  }

  return (
    <div className="space-y-5" data-testid="pending-group-list">
      {sections.map(({ group, visibleItems }) => (
        <PendingGroupSection
          key={group.key}
          group={{ ...group, items: visibleItems }}
          splitByReadiness={splitByReadiness}
          onOpenCard={onOpenCard}
        />
      ))}
    </div>
  );
}
