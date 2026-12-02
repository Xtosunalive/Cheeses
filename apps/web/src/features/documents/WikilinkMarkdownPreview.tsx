import { getConceptPaletteVars } from "@/lib/concept-palette";
import { PlusOutlined } from "@ant-design/icons";
import { normalizeTerm } from "@cheeses/shared";
import { Button as AntButton } from "antd";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

const WIKILINK_REGEX = /\[\[([^[\]\r\n]+?)\]\]/g;

export interface DocumentConceptTokenInfo {
  entityKey: string;
  name: string;
  colorIndex: number;
  kind: "certified" | "pending";
}

export interface PlainTextConceptTarget extends DocumentConceptTokenInfo {
  terms: string[];
}

export interface TextSelectionCreatePayload {
  text: string;
  lineNo: number;
  excerpt: string;
}

function extractWikilinkTarget(rawInner: string): string {
  const withoutAlias = rawInner.split("|")[0] ?? rawInner;
  const withoutHeading = withoutAlias.split("#")[0] ?? withoutAlias;
  return withoutHeading.trim();
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findEnclosingElement(node: Node | null, selector: string): HTMLElement | null {
  let current: Node | null = node;
  while (current) {
    if (current instanceof HTMLElement && current.matches(selector)) {
      return current;
    }
    current = current.parentNode;
  }
  return null;
}

export interface WikilinkMarkdownPreviewProps {
  content: string;
  targetConceptMap?: Map<string, DocumentConceptTokenInfo>;
  plainTextConcepts?: PlainTextConceptTarget[];
  activeEntityKey?: string | null;
  focusedLine?: number | null;
  onSelectConcept?: (entityKey: string, lineNo: number) => void;
  onCreateFromSelection?: (payload: TextSelectionCreatePayload) => void;
}

export function WikilinkMarkdownPreview({
  content,
  targetConceptMap,
  plainTextConcepts,
  activeEntityKey,
  focusedLine,
  onSelectConcept,
  onCreateFromSelection,
}: WikilinkMarkdownPreviewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [selectionPopover, setSelectionPopover] = useState<{
    text: string;
    lineNo: number;
    excerpt: string;
    left: number;
    top: number;
  } | null>(null);

  useEffect(() => {
    if (!focusedLine || focusedLine < 1) return;
    const target = containerRef.current?.querySelector<HTMLElement>(
      `[data-line-no="${focusedLine}"]`,
    );
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [focusedLine]);

  useEffect(() => {
    if (!selectionPopover) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSelectionPopover(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectionPopover]);

  const rawLines = useMemo(() => content.replace(/\r\n/g, "\n").split("\n"), [content]);

  // Build matcher for evidence-linked plain-text concepts (concepts created via text selection without modifying source .md)
  const plainTextMatcher = useMemo(() => {
    if (!plainTextConcepts || plainTextConcepts.length === 0) return null;
    const termPairs: Array<{ term: string; norm: string; info: PlainTextConceptTarget }> = [];
    const seenTerm = new Set<string>();
    for (const item of plainTextConcepts) {
      for (const rawTerm of item.terms) {
        const trimmed = rawTerm.trim();
        const norm = normalizeTerm(trimmed);
        if (!trimmed || !norm || seenTerm.has(norm)) continue;
        seenTerm.add(norm);
        termPairs.push({ term: trimmed, norm, info: item });
      }
    }
    if (termPairs.length === 0) return null;
    // Longest match first so "Apache Kafka" matches before "Kafka"
    termPairs.sort((a, b) => b.term.length - a.term.length);
    const pattern = termPairs.map((p) => escapeRegExp(p.term)).join("|");
    const byNorm = new Map(termPairs.map((p) => [p.norm, p.info]));
    return {
      regex: new RegExp(`(${pattern})`, "gi"),
      byNorm,
    };
  }, [plainTextConcepts]);

  const entries = useMemo(() => {
    let activeFence: string | null = null;
    return rawLines.map((text, idx) => {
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
  }, [rawLines]);

  const handleMouseUp = () => {
    if (!onCreateFromSelection || !containerRef.current) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelectionPopover(null);
      return;
    }

    const selectedText = sel.toString().trim();
    if (
      selectedText.length < 1 ||
      selectedText.length > 40 ||
      /[\r\n]/.test(selectedText) ||
      selectedText.includes("[[") ||
      selectedText.includes("]]")
    ) {
      setSelectionPopover(null);
      return;
    }

    // Do not pop up if selection starts or ends inside an existing concept pill
    if (
      findEnclosingElement(sel.anchorNode, '[data-testid="wikilink-highlight"]') ||
      findEnclosingElement(sel.focusNode, '[data-testid="wikilink-highlight"]')
    ) {
      setSelectionPopover(null);
      return;
    }

    const anchorLineEl = findEnclosingElement(sel.anchorNode, "[data-line-no]");
    const focusLineEl = findEnclosingElement(sel.focusNode, "[data-line-no]");
    if (
      !anchorLineEl ||
      !focusLineEl ||
      anchorLineEl !== focusLineEl ||
      !containerRef.current.contains(anchorLineEl) ||
      anchorLineEl.dataset.codeLine === "true"
    ) {
      setSelectionPopover(null);
      return;
    }

    const lineNo = Number.parseInt(anchorLineEl.dataset.lineNo ?? "", 10);
    if (!Number.isFinite(lineNo) || lineNo < 1) {
      setSelectionPopover(null);
      return;
    }

    const excerpt = (rawLines[lineNo - 1] ?? selectedText).trim();
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    const containerRect = containerRef.current.getBoundingClientRect();
    const rawLeft = rect.left + rect.width / 2 - containerRect.left;
    const clampedLeft = Math.max(76, Math.min(Math.max(76, containerRect.width - 76), rawLeft));
    const top = Math.max(6, rect.top - containerRect.top - 36);

    setSelectionPopover({
      text: selectedText,
      lineNo,
      excerpt,
      left: clampedLeft,
      top,
    });
  };

  const renderConceptPill = (
    key: string,
    label: string,
    info: DocumentConceptTokenInfo | undefined,
    lineNo: number,
    matchSource: "wikilink" | "evidence",
  ): { node: ReactNode; isActive: boolean; colorIndex: number } => {
    const colorIndex = info?.colorIndex ?? 0;
    const palette = getConceptPaletteVars(colorIndex);
    const isActive = Boolean(activeEntityKey && info?.entityKey === activeEntityKey);
    const isDimmed = Boolean(activeEntityKey && !isActive);

    const commonStyle = {
      backgroundColor: isActive ? palette.activeBg : palette.bg,
      borderWidth: "1px",
      borderStyle: matchSource === "evidence" ? ("dashed" as const) : ("solid" as const),
      borderColor: isActive ? palette.dot : palette.border,
      color: palette.text,
      opacity: isDimmed ? 0.38 : 1,
      boxShadow: isActive ? `0 0 0 2px ${palette.line}` : undefined,
    };

    if (info && onSelectConcept) {
      return {
        isActive,
        colorIndex,
        node: (
          <button
            key={key}
            type="button"
            onClick={() => onSelectConcept(info.entityKey, lineNo)}
            title={`${info.name}（点击高亮全文位置并查看概念卡）`}
            className="inline-flex items-center rounded-[4px] px-1.5 py-0 font-medium transition-all duration-150 cursor-pointer align-baseline"
            style={commonStyle}
            data-testid="wikilink-highlight"
            data-match-source={matchSource}
            data-concept-key={info.entityKey}
            data-color-index={colorIndex}
            data-active={isActive ? "true" : undefined}
          >
            {label}
          </button>
        ),
      };
    }

    return {
      isActive,
      colorIndex,
      node: (
        <span
          key={key}
          className="inline-block rounded-[4px] px-1.5 py-0 font-medium transition-opacity duration-150"
          style={commonStyle}
          data-testid="wikilink-highlight"
          data-match-source={matchSource}
          data-concept-key={info?.entityKey}
          data-color-index={colorIndex}
          data-active={isActive ? "true" : undefined}
        >
          {label}
        </span>
      ),
    };
  };

  const renderPlainSegment = (
    segment: string,
    lineNo: number,
    segOffset: number,
    onMatchedActive: (colorIdx: number) => void,
  ): ReactNode[] => {
    if (!plainTextMatcher || !segment) return [segment];

    const out: ReactNode[] = [];
    let last = 0;
    plainTextMatcher.regex.lastIndex = 0;
    let m: RegExpExecArray | null = null;

    while (true) {
      m = plainTextMatcher.regex.exec(segment);
      if (!m) break;
      if (m.index > last) {
        out.push(segment.slice(last, m.index));
      }
      const matchedText = m[0];
      const info = plainTextMatcher.byNorm.get(normalizeTerm(matchedText));
      if (info) {
        const pill = renderConceptPill(
          `ev-${lineNo}-${segOffset}-${m.index}`,
          matchedText,
          info,
          lineNo,
          "evidence",
        );
        if (pill.isActive) {
          onMatchedActive(pill.colorIndex);
        }
        out.push(pill.node);
      } else {
        out.push(matchedText);
      }
      last = m.index + matchedText.length;
    }

    if (last < segment.length) {
      out.push(segment.slice(last));
    }
    return out;
  };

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
        const plainChunk = line.slice(lastIndex, match.index);
        parts.push(
          ...renderPlainSegment(plainChunk, lineNo, lastIndex, (c) => {
            matchedActiveColorIndex = c;
          }),
        );
      }

      const fullToken = match[0];
      const rawInner = match[1] ?? "";
      const targetName = extractWikilinkTarget(rawInner);
      const normKey = normalizeTerm(targetName);
      const info = normKey ? targetConceptMap?.get(normKey) : undefined;
      const pill = renderConceptPill(
        `wl-${lineNo}-${match.index}`,
        fullToken,
        info,
        lineNo,
        "wikilink",
      );
      if (pill.isActive) {
        matchedActiveColorIndex = pill.colorIndex;
      }
      parts.push(pill.node);

      lastIndex = match.index + fullToken.length;
    }

    if (lastIndex < line.length) {
      const trailingChunk = line.slice(lastIndex);
      parts.push(
        ...renderPlainSegment(trailingChunk, lineNo, lastIndex, (c) => {
          matchedActiveColorIndex = c;
        }),
      );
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
        data-code-line={entry.isCodeLine ? "true" : undefined}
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
      onMouseUp={handleMouseUp}
      onMouseDown={(e) => {
        if (
          selectionPopover &&
          !(
            e.target instanceof HTMLElement &&
            e.target.closest('[data-testid="selection-create-concept-btn"]')
          )
        ) {
          setSelectionPopover(null);
        }
      }}
      className="relative rounded-[10px] border-hairline bg-[var(--surface-elevated)] py-2.5 overflow-x-auto"
      data-testid="document-preview"
    >
      {selectionPopover && onCreateFromSelection ? (
        <div
          className="absolute z-30 -translate-x-1/2"
          style={{ left: selectionPopover.left, top: selectionPopover.top }}
        >
          <AntButton
            type="primary"
            size="small"
            icon={
              <span aria-hidden="true">
                <PlusOutlined />
              </span>
            }
            className="shadow-md"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              const payload = {
                text: selectionPopover.text,
                lineNo: selectionPopover.lineNo,
                excerpt: selectionPopover.excerpt,
              };
              setSelectionPopover(null);
              window.getSelection()?.removeAllRanges();
              onCreateFromSelection(payload);
            }}
            data-testid="selection-create-concept-btn"
          >
            新建为概念
          </AntButton>
        </div>
      ) : null}

      {renderedLines}
    </div>
  );
}
