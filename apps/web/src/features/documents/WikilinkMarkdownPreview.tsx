import { getConceptPaletteVars } from "@/lib/concept-palette";
import { theme } from "antd";
import { type MouseEvent as ReactMouseEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  type ExistingConceptOption,
  type SelectionAnchor,
  SelectionToolbar,
} from "./SelectionToolbar";
import { renderLineTokens } from "./wikilink-pill";
import {
  buildLineEntries,
  buildPlainTextMatcher,
  findEnclosingElement,
  normalizeSelectedTerm,
} from "./wikilink-utils";
import type { DocumentConceptTokenInfo, PlainTextConceptTarget } from "./wikilink-utils";
import type { TextSelectionCreatePayload } from "./wikilink-utils";

export type {
  DocumentConceptTokenInfo,
  PlainTextConceptTarget,
  TextSelectionCreatePayload,
} from "./wikilink-utils";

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
  const { token } = theme.useToken();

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

  // Matcher for evidence-linked plain-text concepts (created/linked via text selection without modifying source .md)
  const plainTextMatcher = useMemo(
    () => buildPlainTextMatcher(plainTextConcepts),
    [plainTextConcepts],
  );

  const entries = useMemo(() => buildLineEntries(rawLines), [rawLines]);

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

  const pillDeps = { activeEntityKey, onSelectConcept };

  const renderedLines = entries.map((entry) => {
    const tokenResult = entry.isCodeLine
      ? { nodes: [entry.text || "\u00A0"], matchedActiveColorIndex: null }
      : renderLineTokens(entry.text, entry.lineNo, targetConceptMap, plainTextMatcher, pillDeps);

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
        className="grid grid-cols-[40px_1fr] gap-3 px-3 py-1 transition-colors duration-200"
        style={
          isHighlighted
            ? {
                backgroundColor: hasActiveConcept ? activePalette.line : token.colorWarningBg,
                boxShadow: `inset 3px 0 0 ${
                  hasActiveConcept ? activePalette.dot : token.colorWarning
                }`,
              }
            : undefined
        }
      >
        <span
          className="t-12 select-none text-right tabular-nums"
          style={{
            color: hasActiveConcept
              ? activePalette.text
              : isFocusedLine
                ? token.colorWarning
                : token.colorTextTertiary,
            fontWeight: isHighlighted ? 600 : 400,
          }}
        >
          {entry.lineNo}
        </span>
        <span
          className={
            entry.isCodeLine
              ? "t-12 whitespace-pre-wrap break-words font-mono"
              : "t-14 whitespace-pre-wrap break-words leading-relaxed"
          }
          style={{
            color: entry.isCodeLine ? token.colorTextTertiary : token.colorText,
          }}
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
      className="overflow-x-auto rounded-[10px] py-2.5"
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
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
