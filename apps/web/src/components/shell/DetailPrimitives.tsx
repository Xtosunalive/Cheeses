import type { ConceptProperties } from "@cheeses/shared";
import { theme } from "antd";
import type { ReactNode } from "react";
import { PropertyValue } from "./PropertyValue";

/**
 * 详情页与轻量预览面共享文档流原子原语（ADR-075 / ADR-084）：
 * 概念详情、待确认概念、文章预览与文档内轻阅读卡统一复用，避免跨 feature 深导与样式分裂。
 */

/** 文档流节标题唯一形态：14px Medium + 二阶文字色，meta 承载裸数字等次级信息。 */
export function DetailSectionLabel({
  label,
  meta,
  required,
}: {
  label: string;
  meta?: string | number;
  required?: boolean;
}): ReactNode {
  const { token } = theme.useToken();
  const metaText = meta === undefined || meta === "" ? null : String(meta);
  return (
    <div className="flex items-center gap-2">
      <span className="font-medium" style={{ color: token.colorTextSecondary }}>
        {label}
        {required ? (
          <span className="ml-0.5" style={{ color: token.colorError }}>
            *
          </span>
        ) : null}
      </span>
      {metaText ? (
        <span className="tabular-nums" style={{ color: token.colorTextTertiary }}>
          {metaText}
        </span>
      ) : null}
    </div>
  );
}

/** 有序数字核心要点列表（概念详情与轻阅读卡共用，统一 `1. 2. 3.`，零蓝圆点）。 */
export function KeyPointsList({
  keyPoints,
  emptyText,
  testId,
}: {
  keyPoints: readonly string[];
  emptyText?: string;
  testId?: string;
}): ReactNode {
  const { token } = theme.useToken();

  if (keyPoints.length === 0) {
    return emptyText ? (
      <p className="m-0" style={{ color: token.colorTextTertiary }}>
        {emptyText}
      </p>
    ) : null;
  }

  return (
    <ol className="m-0 space-y-1.5 pl-0" data-testid={testId}>
      {keyPoints.map((point, index) => (
        <li
          key={`${index}-${point}`}
          className="flex list-none items-start gap-2"
          style={{ color: token.colorText }}
        >
          <span
            className="mt-0.5 w-5 shrink-0 text-right tabular-nums"
            style={{ color: token.colorTextTertiary }}
            aria-hidden="true"
          >
            {index + 1}.
          </span>
          <span className="min-w-0 break-words">{point}</span>
        </li>
      ))}
    </ol>
  );
}

/** 自由属性行清单（检查器、抽屉与轻阅读卡共用，键左值右 + 极细底分割线）。 */
export function PropertyList({
  properties,
  emptyText,
  maxItems,
  testId = "read-property-tiles",
}: {
  properties: ConceptProperties;
  emptyText?: string;
  maxItems?: number;
  testId?: string;
}): ReactNode {
  const { token } = theme.useToken();
  const rawEntries = Object.entries(properties);
  const entries = maxItems === undefined ? rawEntries : rawEntries.slice(0, maxItems);

  if (entries.length === 0) {
    return emptyText ? (
      <p className="m-0" style={{ color: token.colorTextTertiary }}>
        {emptyText}
      </p>
    ) : null;
  }

  return (
    <div data-testid={testId}>
      {entries.map(([key, value], index) => (
        <div
          key={key}
          className="flex items-baseline justify-between gap-3 py-1.5"
          style={index > 0 ? { borderTop: `1px solid ${token.colorBorderSecondary}` } : undefined}
          data-testid="read-property-tile"
          data-property-key={key}
        >
          <span className="shrink-0" style={{ color: token.colorTextTertiary }}>
            {key}
          </span>
          <div className="min-w-0 break-words text-right font-medium">
            <PropertyValue value={String(value)} />
          </div>
        </div>
      ))}
    </div>
  );
}
