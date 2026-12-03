import type { ConceptProperties } from "@cheeses/shared";
import { Card, theme } from "antd";
import type { CSSProperties } from "react";
import { useDetailTileStyle } from "./CertifiedDetailSections";

/**
 * Read-mode independent rounded frames of the concept detail page (ADR-037):
 * summary box, numbered key-points box and the 2-column light-tile property grid.
 */

export function SummaryBox({ summary }: { summary: string }) {
  const { token } = theme.useToken();
  const tileStyle = useDetailTileStyle();

  return (
    <Card size="small" title="简介">
      {summary.trim() ? (
        <p className="t-14 m-0 px-1" style={{ color: token.colorText }}>
          {summary}
        </p>
      ) : (
        <div className="t-12 px-3 py-2.5" style={{ ...tileStyle, color: token.colorTextTertiary }}>
          暂无简介
        </div>
      )}
    </Card>
  );
}

export function KeyPointsBox({ keyPoints }: { keyPoints: string[] }) {
  const { token } = theme.useToken();
  const tileStyle = useDetailTileStyle();

  return (
    <Card
      size="small"
      title="核心要点"
      extra={
        <span className="t-12 tabular-nums" style={{ color: token.colorTextTertiary }}>
          {keyPoints.length} 条
        </span>
      }
    >
      {keyPoints.length === 0 ? (
        <div className="t-12 px-3 py-2.5" style={{ ...tileStyle, color: token.colorTextTertiary }}>
          暂无核心要点
        </div>
      ) : (
        <ol className="m-0 space-y-1.5 pl-1" data-testid="read-key-points-list">
          {keyPoints.map((point, index) => (
            <li
              key={`${index}-${point}`}
              className="t-14 flex list-none items-start gap-2"
              style={{ color: token.colorText }}
            >
              <span
                className="t-12 mt-0.5 w-5 shrink-0 text-right tabular-nums"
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
    </Card>
  );
}

export function PropertyTilesBox({ properties }: { properties: ConceptProperties }) {
  const { token } = theme.useToken();
  const tileStyle = useDetailTileStyle();
  const entries = Object.entries(properties);
  const keyStyle: CSSProperties = { color: token.colorTextTertiary };
  const valueStyle: CSSProperties = { color: token.colorText };

  return (
    <Card size="small" title="自由属性">
      {entries.length === 0 ? (
        <div className="t-12 px-3 py-2.5" style={{ ...tileStyle, color: token.colorTextTertiary }}>
          暂无自由属性
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="read-property-tiles">
          {entries.map(([key, value]) => (
            <div
              key={key}
              className="rounded-[6px] px-3 py-2"
              style={{
                background: token.colorFillQuaternary,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
              data-testid="read-property-tile"
              data-property-key={key}
            >
              <div className="t-12" style={keyStyle}>
                {key}
              </div>
              <div className="t-14 mt-1 break-words font-medium" style={valueStyle}>
                {String(value)}
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
