import { type ReactNode, useEffect, useRef } from "react";

const WIKILINK_REGEX = /\[\[([^[\]\r\n]+?)\]\]/g;

function renderHighlightedLine(line: string, lineIndex: number): ReactNode[] {
  const parts: ReactNode[] = [];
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
    parts.push(
      <span
        key={`wl-${lineIndex}-${match.index}`}
        className="inline-block rounded-[4px] px-1 py-0.2 font-medium"
        style={{
          backgroundColor: "var(--indigo-3)",
          borderWidth: "0.5px",
          borderStyle: "solid",
          borderColor: "var(--indigo-6)",
          color: "var(--indigo-11)",
        }}
        data-testid="wikilink-highlight"
      >
        {fullToken}
      </span>,
    );

    lastIndex = match.index + fullToken.length;
  }

  if (lastIndex < line.length) {
    parts.push(line.slice(lastIndex));
  }

  return parts.length > 0 ? parts : ["\u00A0"];
}

export function WikilinkMarkdownPreview({
  content,
  highlightedLine,
}: {
  content: string;
  highlightedLine?: number | null;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!highlightedLine || highlightedLine < 1) return;
    const target = containerRef.current?.querySelector<HTMLElement>(
      `[data-line-no="${highlightedLine}"]`,
    );
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [highlightedLine]);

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

  const renderedLines = entries.map((entry) => {
    const isHighlighted = Boolean(highlightedLine && entry.lineNo === highlightedLine);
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
                backgroundColor: "var(--amber-3)",
                boxShadow: "inset 2px 0 0 var(--amber-9)",
              }
            : undefined
        }
      >
        <span
          className="select-none text-right t-12 tabular-nums"
          style={{ color: isHighlighted ? "var(--amber-11)" : "var(--text-muted)" }}
        >
          {entry.lineNo}
        </span>
        <span
          className={
            entry.isCodeLine
              ? "t-12 font-mono text-[var(--text-muted)] whitespace-pre-wrap break-words"
              : "t-13 text-[var(--text-primary)] whitespace-pre-wrap break-words"
          }
        >
          {entry.isCodeLine
            ? entry.text || "\u00A0"
            : renderHighlightedLine(entry.text, entry.lineNo)}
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
