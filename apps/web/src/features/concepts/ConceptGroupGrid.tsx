import { ConceptGroupCard } from "@/features/concepts/ConceptGroupCard";
import { markPointerMove } from "@/features/concepts/pointer-tracker";
import type { ConceptCard, ConceptGroup, ConceptGroupBy, ConceptGroupJump } from "@cheeses/shared";
import { Pagination, theme } from "antd";

export interface ConceptGroupGridProps {
  groups: ConceptGroup[];
  groupBy: ConceptGroupBy;
  /** 每页列数（1 → 2 列，沿用 ZonesPanel 响应式先例）。 */
  cols: number;
  /** 每页组卡数（容器可用宽高算出的列 × 行；`Infinity` = 未测得，展示全部）。 */
  pageSize: number;
  page: number;
  onPageChange: (page: number) => void;
  /** 容器级受控悬停键（提升至 ConceptsOverview，motion layout 补位的重渲染信号）。 */
  hoveredCardKey: string | null;
  onHoverCardKeyChange: (key: string | null) => void;
  onOpenGroup: (group: ConceptGroup) => void;
  onOpenCard: (card: ConceptCard) => void;
  onJump: (jump: ConceptGroupJump) => void;
}

/**
 * 组卡网格（v1.2 ADR-068 ③ / 契约 07 §三.8）：沿用 ZonesPanel 响应式先例 1 → 2 列，
 * 按视口分页保证当前页一屏不滚动，底部简版分页控件（antd Pagination simple）；
 * 组卡因内部小卡展开变高时，同列其它组卡由 motion layout 投影平滑滑动补位
 * （用户裁决方案 ②，motion/framer-motion）；
 * 组间顺序沿用服务端投影（特殊组沉底），前端不重写聚合。
 */
export function ConceptGroupGrid({
  groups,
  groupBy,
  cols,
  pageSize,
  page,
  onPageChange,
  hoveredCardKey,
  onHoverCardKeyChange,
  onOpenGroup,
  onOpenCard,
  onJump,
}: ConceptGroupGridProps) {
  const { token } = theme.useToken();
  const paged = Number.isFinite(pageSize)
    ? groups.slice((page - 1) * pageSize, page * pageSize)
    : groups;
  const pages = Number.isFinite(pageSize) ? Math.max(1, Math.ceil(groups.length / pageSize)) : 1;

  return (
    <div>
      <div
        className="grid grid-cols-1 items-start gap-3"
        style={cols > 1 ? { gridTemplateColumns: "1fr 1fr" } : undefined}
        onMouseMove={(event) => markPointerMove(event.clientX, event.clientY)}
        data-testid="concept-group-grid"
        data-group-by={groupBy}
      >
        {paged.map((group) => (
          <ConceptGroupCard
            key={group.key}
            group={group}
            groupBy={groupBy}
            hoveredCardKey={hoveredCardKey}
            onHoverCardKeyChange={onHoverCardKeyChange}
            onOpenGroup={() => onOpenGroup(group)}
            onOpenCard={onOpenCard}
            onJump={onJump}
          />
        ))}
      </div>
      {pages > 1 ? (
        <div className="flex justify-center pt-4" data-testid="concept-group-pagination">
          <Pagination
            simple
            size="small"
            current={Math.min(page, pages)}
            pageSize={pageSize}
            total={groups.length}
            onChange={onPageChange}
            showSizeChanger={false}
            aria-label="组卡分页"
          />
        </div>
      ) : null}
      {groups.length === 0 ? (
        <div className="py-8 text-center" style={{ color: token.colorTextTertiary }}>
          暂无分组
        </div>
      ) : null}
    </div>
  );
}
