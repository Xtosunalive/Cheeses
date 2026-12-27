import {
  formatCertifiedFirstEvidenceLine,
  formatConceptError,
  formatPendingExcerpt,
} from "@/features/glossary/concept-card-content";
import type { ConceptCard } from "@cheeses/shared";
import { theme } from "antd";

export interface ConceptCardExpansionBodyProps {
  card: ConceptCard;
  /** 按当前分组视角推导好的路径列表（`pathLineForGroupBy` 的结果）。 */
  paths: readonly string[];
}

/**
 * 概念小卡与浏览弹窗卡共用的就地展开区内容（用户裁决 2026-12-05，两处动作一致）：
 * 默认只显名称 + 别名，悬停 / 键盘聚焦展开「简介 + 路径」——按状态给已确认 = 简介、
 * 待确认 = 来源摘录、格式异常 = 错误信息。不放要点 / 标签 / 跨篇与漂移提示（详情见概念详情页）。
 */
export function ConceptCardExpansionBody({ card, paths }: ConceptCardExpansionBodyProps) {
  const { token } = theme.useToken();
  const firstEvidenceLine =
    card.certification === "certified" ? formatCertifiedFirstEvidenceLine(card) : "";
  return (
    <div
      className="space-y-1 px-2.5 pb-2 pt-1.5"
      style={{ borderTop: `1px dashed ${token.colorBorderSecondary}` }}
    >
      {card.format_status === "invalid" && card.format_error ? (
        <div className="truncate" style={{ color: token.colorError }}>
          {formatConceptError(card.format_error)}
        </div>
      ) : card.certification === "pending" ? (
        <div className="truncate" style={{ color: token.colorTextSecondary }}>
          {formatPendingExcerpt(card)}
        </div>
      ) : card.summary ? (
        <div className="truncate" style={{ color: token.colorTextSecondary }}>
          {card.summary}
        </div>
      ) : null}
      {firstEvidenceLine ? (
        <div
          className="truncate font-mono tabular-nums"
          style={{ color: token.colorTextTertiary }}
          data-testid="concept-card-first-evidence-line"
        >
          {firstEvidenceLine}
        </div>
      ) : null}
      {paths.length > 0 ? (
        <div className="truncate" style={{ color: token.colorTextQuaternary }}>
          {/* v3.2 #74：路径串联去中点分隔，改顿号（路径内已含斜杠，不再叠加歧义分隔） */}
          {paths.join("、")}
        </div>
      ) : null}
    </div>
  );
}
