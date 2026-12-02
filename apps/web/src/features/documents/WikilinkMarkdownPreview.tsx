import { getConceptPaletteVars } from "@/lib/concept-palette";
import { normalizeTerm } from "@cheeses/shared";
import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type ExistingConceptOption,
  type SelectionAnchor,
  SelectionToolbar,
} from "./SelectionToolbar";

const WIKILINK_REGEX = /\[\[([^[\]\r\n]+?)\]\]/g;

export interface DocumentConceptTokenInfo {
  entityKey: string;
  name: string;
  colorIndex: number;
  kind: "certified" | "pending";
}

export interface PlainTextConceptTarget extends DocumentConceptTokenInfo {
  terms: string[];
  evidenceLines?: number[];
}

export interface TextSelectionCreatePayload {
  text: string;
  lineNo: number;
  excerpt: string;
  existingConflictName?: string;
}

function extractWikilinkTarget(rawInner: string): string {
  const withoutAlias = rawInner.split("|")[0] ?? rawInner;
  const withoutHeading = withoutAlias.split("#")[0] ?? withoutAlias;
  return withoutHeading.trim();
}

function normalizeSelectedTerm(raw: string): string {
  const trimmed = raw.trim();
  const fullWikilink = /^\[\[([^[\]\r\n]+?)\]\]$/.exec(trimmed);
  if (fullWikilink?.[1]) {
    return extractWikilinkTarget(fullWikilink[1]);
  }
  return trimmed.replace(/^\[+/, "").replace(/\]+$/, "").trim();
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
  existingConcepts?: ExistingConceptOption[];
  isLinkingExisting?: boolean;
  linkExistingError?: string | null;
  activeEntityKey?: string | null;
  focusedLine?: number | null;
  onSelectConcept?: (entityKey: string, lineNo: number) => void;
  onCreateFromSelection?: (payload: TextSelectionCreatePayload) => void;
  onInspectExistingFromSelection?: (conceptId: string, lineNo: number) => void;
  onLinkExistingFromSelection?: (params: {
    conceptId: string;
    addAsAlias: boolean;
    selectedText: string;
    lineNo: number;
    excerpt: string;
  }) => Promise<boolean>;
}

export function WikilinkMarkdownPreview({
  content,
  targetConceptMap,
  plainTextConcepts,
  existingConcepts = [],
  isLinkingExisting = false,
  linkExistingError = null,
  activeEntityKey,
  focusedLine,
  onSelectConcept,
  onCreateFromSelection,
  onInspectExistingFromSelection,
  onLinkExistingFromSelection,
}: WikilinkMarkdownPreviewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [selectionAnchor, setSelectionAnchor] = useState<SelectionAnchor | null>(null);

  useEffect(() => {
    if (!focusedLine || focusedLine < 1) return;
    const target = containerRef.current?.querySelector<HTMLElement>(
      `[data-line-no="${focusedLine}"]`,
    );
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [focusedLine]);

  const rawLines = useMemo(() => content.replace(/\r\n/g, "\n").split("\n"), [content]);

  // Build matcher for evidence-linked plain-text concepts (concepts created/linked via text selection without modifying source .md)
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

  const handleMouseUp = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!onCreateFromSelection || !containerRef.current) return;
    // Ignore React portal events bubbling from SelectionToolbar
    if (event.target instanceof Node && !containerRef.current.contains(event.target)) {
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelectionAnchor(null);
      return;
    }

    const rawSelected = sel.toString().trim();
    if (!rawSelected || /[\r\n]/.test(rawSelected)) {
      setSelectionAnchor(null);
      return;
    }

    const selectedText = normalizeSelectedTerm(rawSelected);
    if (
      selectedText.length < 1 ||
      selectedText.length > 40 ||
      selectedText.includes("[[") ||
      selectedText.includes("]]")
    ) {
      setSelectionAnchor(null);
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
      setSelectionAnchor(null);
      return;
    }

    const lineNo = Number.parseInt(anchorLineEl.dataset.lineNo ?? "", 10);
    if (!Number.isFinite(lineNo) || lineNo < 1) {
      setSelectionAnchor(null);
      return;
    }

    const excerpt = (rawLines[lineNo - 1] ?? selectedText).trim();
    const range = sel.getRangeAt(0);
    const domRect = range.getBoundingClientRect();
    if (domRect.width === 0 && domRect.height === 0) {
      setSelectionAnchor(null);
      return;
    }

    const containerRect = containerRef.current.getBoundingClientRect();
    setSelectionAnchor({
      text: selectedText,
      lineNo,
      excerpt,
      rect: {
        left: domRect.left,
        top: domRect.top,
        right: domRect.right,
        bottom: domRect.bottom,
        width: domRect.width,
        height: domRect.height,
      },
      containerLeft: containerRect.left,
      containerRight: containerRect.right,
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
          // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard access lives in SidePanel concept rows; focusable button/tabindex breaks native drag-to-select inside inline highlights in Chromium
          <span
            key={key}
            onClick={() => {
              const sel = window.getSelection();
              if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
                return;
              }
              onSelectConcept(info.entityKey, lineNo);
            }}
            title={`${info.name}（点击高亮查看要点；划选可复用或另建概念）`}
            className="inline rounded-[4px] px-1.5 py-0 font-medium transition-all duration-150 cursor-pointer align-baseline select-text"
            style={commonStyle}
            data-testid="wikilink-highlight"
            data-match-source={matchSource}
            data-concept-key={info.entityKey}
            data-color-index={colorIndex}
            data-active={isActive ? "true" : undefined}
          >
            {label}
          </span>
        ),
      };
    }

    return {
      isActive,
      colorIndex,
      node: (
        <span
          key={key}
          className="inline rounded-[4px] px-1.5 py-0 font-medium transition-opacity duration-150 select-text"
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
      const allowedOnLine =
        info &&
        (!info.evidenceLines ||
          info.evidenceLines.length === 0 ||
          info.evidenceLines.includes(lineNo));
      if (info && allowedOnLine) {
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
      className="relative rounded-[10px] border-hairline bg-[var(--surface-elevated)] py-2.5 overflow-x-auto"
      data-testid="document-preview"
    >
      {renderedLines}

      {onCreateFromSelection ? (
        <SelectionToolbar
          anchor={selectionAnchor}
          existingConcepts={existingConcepts}
          isLinking={isLinkingExisting}
          linkError={linkExistingError}
          onClose={() => setSelectionAnchor(null)}
          onCreateConcept={onCreateFromSelection}
          onInspectExistingConcept={(conceptId, lineNo) => {
            onInspectExistingFromSelection?.(conceptId, lineNo);
          }}
          onLinkExistingConcept={async (params) => {
            const ok = await onLinkExistingFromSelection?.(params);
            if (ok !== false) {
              window.getSelection()?.removeAllRanges();
              setSelectionAnchor(null);
            }
          }}
        />
      ) : null}
    </div>
  );
}
