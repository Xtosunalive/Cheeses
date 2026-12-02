import { getConceptPaletteVars } from "@/lib/concept-palette";
import { normalizeTerm } from "@cheeses/shared";
import { type ReactNode, useEffect, useRef } from "react";

const WIKILINK_REGEX = /\[\[([^[\]\r\n]+?)\]\]/g;

export interface DocumentConceptTokenInfo {
  entityKey: string;
  name: string;
  colorIndex: number;
  kind: "certified" | "pending";
}

function extractWikilinkTarget(rawInner: string): string {
  const withoutAlias = rawInner.split("|")[0] ?? rawInner;
  const withoutHeading = withoutAlias.split("#")[0] ?? withoutAlias;
  return withoutHeading.trim();
}

export interface WikilinkMarkdownPreviewProps {
  content: string;
  targetConceptMap?: Map<string, DocumentConceptTokenInfo>;
  activeEntityKey?: string | null;
  focusedLine?: number | null;
  onSelectConcept?: (entityKey: string, lineNo: number) => void;
}

export function WikilinkMarkdownPreview({
  content,
  targetConceptMap,
  activeEntityKey,
  focusedLine,
  onSelectConcept,
}: WikilinkMarkdownPreviewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!focusedLine || focusedLine < 1) return;
    const target = containerRef.current?.querySelector<HTMLElement>(
      `[data-line-no="${focusedLine}"]`,
    );
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [focusedLine]);

  const rawLines = content.replace(/\r\n/g, "\n").split("\n");
  let activeFence: string | null = null;

  const entries = rawLines.map((text, idx) => {
    const lineNo = idx + 1;
    const trimmed = text.trimStart();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    const marker = fenceMatch?.[1];
    let isCodeLine = activeFence !== null;

    if (marker) {
      const fenceChar = marker.charAt(0);
      if (!activeFence) {
        activeFence = fenceChar;
        isCodeLine = true;
      } else if (fenceChar === activeFence) {
        activeFence = null;
        isCodeLine = true;
      }
    }

    return {
      lineNo,
      text,
      isCodeLine,
    };
  });

  const renderLineTokens = (
    line: string,
    lineNo: number,
  ): { nodes: ReactNode[]; matchedActiveColorIndex: number | null } => {
    const parts: ReactNode[] = [];
    let matchedActiveColorIndex: number | null = null;
    let lastIndex = 0;
    let match: RegExpExecArray | null = null;
    WIKILINK_REGEX.lastIndex = 0;

    while (true) {
      match = WIKILINK_REGEX.exec(line);
      if (!match) break;

      if (match.index > lastIndex) {
        parts.push(line.slice(lastIndex, match.index));
      }

      const fullToken = match[0];
      const rawInner = match[1] ?? "";
      const targetName = extractWikilinkTarget(rawInner);
      const normKey = normalizeTerm(targetName);
      const info = normKey ? targetConceptMap?.get(normKey) : undefined;
      const colorIndex = info?.colorIndex ?? 0;
      const palette = getConceptPaletteVars(colorIndex);
      const isActive = Boolean(activeEntityKey && info?.entityKey === activeEntityKey);
      const isDimmed = Boolean(activeEntityKey && !isActive);

      if (isActive) {
        matchedActiveColorIndex = colorIndex;
      }

      if (info && onSelectConcept) {
        parts.push(
          <button
            key={`wl-${lineNo}-${match.index}`}
            type="button"
            onClick={() => onSelectConcept(info.entityKey, lineNo)}
            title={`${info.name}（点击高亮全文位置并查看概念卡）`}
            className="inline-flex items-center rounded-[4px] px-1.5 py-0 font-medium transition-all duration-150 cursor-pointer align-baseline"
            style={{
              backgroundColor: isActive ? palette.activeBg : palette.bg,
              borderWidth: "1px",
              borderStyle: "solid",
              borderColor: isActive ? palette.dot : palette.border,
              color: palette.text,
              opacity: isDimmed ? 0.38 : 1,
              boxShadow: isActive ? `0 0 0 2px ${palette.line}` : undefined,
            }}
            data-testid="wikilink-highlight"
            data-concept-key={info.entityKey}
            data-color-index={colorIndex}
            data-active={isActive ? "true" : undefined}
          >
            {fullToken}
          </button>,
        );
      } else {
        parts.push(
          <span
            key={`wl-${lineNo}-${match.index}`}
            className="inline-block rounded-[4px] px-1.5 py-0 font-medium transition-opacity duration-150"
            style={{
              backgroundColor: palette.bg,
              borderWidth: "1px",
              borderStyle: "solid",
              borderColor: palette.border,
              color: palette.text,
              opacity: isDimmed ? 0.38 : 1,
            }}
            data-testid="wikilink-highlight"
            data-concept-key={info?.entityKey}
            data-color-index={colorIndex}
            data-active={isActive ? "true" : undefined}
          >
            {fullToken}
          </span>,
        );
      }

      lastIndex = match.index + fullToken.length;
    }

    if (lastIndex < line.length) {
      parts.push(line.slice(lastIndex));
    }

    return {
      nodes: parts.length > 0 ? parts : ["\u00A0"],
      matchedActiveColorIndex,
    };
  };

  const renderedLines = entries.map((entry) => {
    const tokenResult = entry.isCodeLine
      ? { nodes: [entry.text || "\u00A0"], matchedActiveColorIndex: null }
      : renderLineTokens(entry.text, entry.lineNo);

    const hasActiveConcept = tokenResult.matchedActiveColorIndex !== null;
    const isFocusedLine = Boolean(focusedLine && entry.lineNo === focusedLine);
    const isHighlighted = hasActiveConcept || isFocusedLine;
    const activePalette = getConceptPaletteVars(tokenResult.matchedActiveColorIndex ?? 0);

    return (
      <div
        key={`line-${entry.lineNo}`}
        data-line-no={entry.lineNo}
        data-highlighted={isHighlighted ? "true" : undefined}
        className={
          isHighlighted
            ? "grid grid-cols-[40px_1fr] gap-3 px-3 py-1 transition-colors duration-200"
            : "grid grid-cols-[40px_1fr] gap-3 px-3 py-0.5 hover:bg-[var(--surface-subtle)]/50 transition-colors duration-150"
        }
        style={
          isHighlighted
            ? {
                backgroundColor: hasActiveConcept ? activePalette.line : "var(--amber-3)",
                boxShadow: `inset 3px 0 0 ${hasActiveConcept ? activePalette.dot : "var(--amber-9)"}`,
              }
            : undefined
        }
      >
        <span
          className="select-none text-right t-12 tabular-nums"
          style={{
            color: hasActiveConcept
              ? activePalette.text
              : isFocusedLine
                ? "var(--amber-11)"
                : "var(--text-muted)",
            fontWeight: isHighlighted ? 600 : 400,
          }}
        >
          {entry.lineNo}
        </span>
        <span
          className={
            entry.isCodeLine
              ? "t-12 font-mono text-[var(--text-muted)] whitespace-pre-wrap break-words"
              : "t-13 text-[var(--text-primary)] whitespace-pre-wrap break-words leading-relaxed"
          }
        >
          {tokenResult.nodes}
        </span>
      </div>
    );
  });

  return (
    <div
      ref={containerRef}
      className="rounded-[10px] border-hairline bg-[var(--surface-elevated)] py-2.5 overflow-x-auto"
      data-testid="document-preview"
    >
      {renderedLines}
    </div>
  );
}
