import type { ConceptProperties } from "@cheeses/shared";
import { theme } from "antd";

/**
 * v1.4 概念详情文档流阅读态（契约 07 §三.1 / ADR-075）：模块去卡化——
 * 简介与要点以「节标题 + 内容」平铺主画布，靠留白与节题弱容器感区隔；
 * 自由属性行清单由右侧检查器（页面态）与抽屉单栏（drawer 态）共用。
 */

/** 文档流节标题唯一形态：14px Medium + 二阶文字色（meta 承载裸数字等次级信息）。 */
export function DetailSectionLabel({ label, meta }: { label: string; meta?: string }) {
  const { token } = theme.useToken();
  return (
    <div className="flex items-center gap-2">
      <span className="font-medium" style={{ color: token.colorTextSecondary }}>
        {label}
      </span>
      {meta ? (
        <span className="tabular-nums" style={{ color: token.colorTextTertiary }}>
          {meta}
        </span>
      ) : null}
    </div>
  );
}

export function SummaryBox({ summary }: { summary: string }) {
  const { token } = theme.useToken();

  return (
    <section className="space-y-2" data-testid="concept-summary-section">
      <DetailSectionLabel label="简介" />
      {summary.trim() ? (
        <p className="m-0" style={{ color: token.colorText }}>
          {summary}
        </p>
      ) : (
        <p className="m-0" style={{ color: token.colorTextTertiary }}>
          暂无简介
        </p>
      )}
    </section>
  );
}

export function KeyPointsBox({ keyPoints }: { keyPoints: string[] }) {
  const { token } = theme.useToken();

  return (
    <section className="space-y-2">
      <DetailSectionLabel
        label="核心要点"
        meta={keyPoints.length > 0 ? String(keyPoints.length) : undefined}
      />
      {keyPoints.length === 0 ? (
        <p className="m-0" style={{ color: token.colorTextTertiary }}>
          暂无核心要点
        </p>
      ) : (
        <ol className="m-0 space-y-1.5 pl-0" data-testid="read-key-points-list">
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
      )}
    </section>
  );
}

/** 自由属性行清单（检查器与抽屉共用）；空态由调用方给行动触发器或 emptyText。 */
export function PropertyList({
  properties,
  emptyText,
}: {
  properties: ConceptProperties;
  emptyText?: string;
}) {
  const { token } = theme.useToken();
  const entries = Object.entries(properties);

  if (entries.length === 0) {
    return emptyText ? (
      <p className="m-0" style={{ color: token.colorTextTertiary }}>
        {emptyText}
      </p>
    ) : null;
  }

  return (
    <div data-testid="read-property-tiles">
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
          <span
            className="min-w-0 break-words text-right font-medium"
            style={{ color: token.colorText }}
          >
            {String(value)}
          </span>
        </div>
      ))}
    </div>
  );
}
