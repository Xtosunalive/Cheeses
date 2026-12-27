import type { SearchDocumentHit as SearchDocumentHitData } from "@cheeses/shared";
import { Typography, theme } from "antd";
import { FileText } from "lucide-react";
import { useState } from "react";

export interface SearchDocumentHitProps {
  hit: SearchDocumentHitData;
  onOpenDocument: (documentId: string, lineNo?: number) => void;
}

function parseLocatorLine(locator?: string): number | undefined {
  if (!locator || !locator.startsWith("L")) return undefined;
  const num = Number.parseInt(locator.slice(1), 10);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

/**
 * 搜索工作台文档命中卡片（M37 / 剧本 26）：
 * 点击直达原文（有行号定位时带入行号），不造原段行、不展示中点分隔符。
 */
export function SearchDocumentHit({ hit, onOpenDocument }: SearchDocumentHitProps) {
  const { token } = theme.useToken();
  const [hovered, setHovered] = useState(false);
  const lineNo = parseLocatorLine(hit.locator);

  return (
    <button
      type="button"
      onClick={() => onOpenDocument(hit.id, lineNo)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={() => setHovered(false)}
      className="flex w-full cursor-pointer flex-col gap-1 rounded-[10px] px-4 py-3 text-left transition-colors"
      style={{
        background: hovered ? token.colorFillQuaternary : token.colorBgContainer,
        border: `1px solid ${hovered ? token.colorBorder : token.colorBorderSecondary}`,
      }}
      data-testid={`search-document-hit-${hit.id}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <FileText
            aria-hidden="true"
            className="shrink-0"
            style={{ color: token.colorTextTertiary }}
          />
          <Typography.Text strong className="truncate" style={{ color: token.colorText }}>
            {hit.title || hit.relative_path}
          </Typography.Text>
        </div>
        {hit.locator ? (
          <span
            className="micro shrink-0 rounded px-1.5 py-0.5 font-mono tabular-nums"
            style={{
              background: token.colorBgContainer,
              color: token.colorTextTertiary,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            {hit.locator}
          </span>
        ) : null}
      </div>

      <div className="micro truncate font-mono" style={{ color: token.colorTextTertiary }}>
        {hit.relative_path}
      </div>

      {hit.snippet ? (
        <div className="line-clamp-2 leading-relaxed" style={{ color: token.colorTextSecondary }}>
          {hit.snippet}
        </div>
      ) : null}
    </button>
  );
}
