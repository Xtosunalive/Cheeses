import { getConceptPaletteVars } from "@/lib/concept-palette";
import { type DocumentAmbiguousWikilink, normalizeTerm } from "@cheeses/shared";
import { theme } from "antd";
import { type MouseEvent as ReactMouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { ConceptHoverCard } from "./ConceptHoverCard";
import { RawFrontmatterToggleBar } from "./DocumentFrontmatterSection";
import {
  type ExistingConceptOption,
  type SelectionAnchor,
  SelectionToolbar,
} from "./SelectionToolbar";
import { isLineInFrontmatter, parseFrontmatterPreview } from "./frontmatter-preview";
import { useConceptHoverCard } from "./useConceptHoverCard";
import { renderLineTokens } from "./wikilink-pill";
import {
  type DocumentConceptTokenInfo,
  type PlainTextConceptTarget,
  type TextSelectionCreatePayload,
  buildPlainTextMatcher,
  buildPreviewLineEntries,
  findEnclosingElement,
  normalizeSelectedTerm,
} from "./wikilink-utils";

export type { PlainTextConceptTarget, TextSelectionCreatePayload } from "./wikilink-utils";

export interface WikilinkMarkdownPreviewProps {
  documentId?: string;
  documentHash?: string;
  onManageEvidence?: (id: string) => void;
  content: string;
  targetConceptMap?: Map<string, DocumentConceptTokenInfo>;
  lineBindingByLine?: Map<number, Map<string, DocumentConceptTokenInfo>>;
  ambiguousWikilinks?: DocumentAmbiguousWikilink[];
  plainTextConcepts?: PlainTextConceptTarget[];
  existingConcepts?: ExistingConceptOption[];
  isLinkingExisting?: boolean;
  isStashingPending?: boolean;
  linkExistingError?: string | null;
  quickStashMode?: boolean;
  activeEntityKey?: string | null;
  focusedLine?: number | null;
  showLineNumbers?: boolean;
  onSelectConcept?: (entityKey: string, lineNo: number) => void;
  onStashFromSelection?: (payload: TextSelectionCreatePayload) => void;
  onCreateFromSelection?: (payload: TextSelectionCreatePayload) => void;
  onInspectExistingFromSelection?: (conceptId: string, lineNo: number) => void;
  onLinkExistingFromSelection?: (params: {
    conceptId: string;
    addAsAlias: boolean;
    selectedText: string;
    lineNo: number;
    excerpt: string;
  }) => Promise<boolean>;
  onOpenCertifiedDrawer?: (conceptId: string, name: string, lineNo: number) => void;
  onOpenPendingDrawer?: (pendingKey: string, name: string, lineNo: number) => void;
  onOpenInGraph?: (conceptId: string) => void;
}

export function WikilinkMarkdownPreview({
  documentId,
  documentHash,
  onManageEvidence,
  content,
  targetConceptMap,
  lineBindingByLine,
  ambiguousWikilinks = [],
  plainTextConcepts,
  existingConcepts = [],
  isLinkingExisting = false,
  isStashingPending = false,
  linkExistingError = null,
  quickStashMode = false,
  activeEntityKey,
  focusedLine,
  showLineNumbers = false,
  onSelectConcept,
  onStashFromSelection,
  onCreateFromSelection,
  onInspectExistingFromSelection,
  onLinkExistingFromSelection,
  onOpenCertifiedDrawer,
  onOpenPendingDrawer,
  onOpenInGraph,
}: WikilinkMarkdownPreviewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [selectionAnchor, setSelectionAnchor] = useState<SelectionAnchor | null>(null);
  const { token } = theme.useToken();
  const hoverCardEnabled = Boolean(
    documentId && onOpenCertifiedDrawer && onOpenPendingDrawer && onOpenInGraph,
  );
  const {
    hoverTarget,
    closeCard,
    cancelHoverClose,
    scheduleHoverClose,
    handleContainerMouseMove,
    handleContainerMouseLeave,
    pinConceptFromClick,
  } = useConceptHoverCard({
    enabled: hoverCardEnabled,
    hasSelectionAnchor: selectionAnchor !== null,
  });

  const frontmatter = useMemo(() => parseFrontmatterPreview(content), [content]);
  const docToggleKey = `${documentId ?? ""}::${frontmatter.bodyStartLineOffset}`;
  const [rawToggle, setRawToggle] = useState({ key: docToggleKey, expanded: false });
  const isRawExpanded = rawToggle.key === docToggleKey && rawToggle.expanded;
  const showRawFrontmatter =
    !frontmatter.hasFrontmatter || isRawExpanded || isLineInFrontmatter(frontmatter, focusedLine);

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

  const entries = useMemo(
    () => buildPreviewLineEntries(rawLines, frontmatter.bodyStartLineOffset, showRawFrontmatter),
    [rawLines, frontmatter.bodyStartLineOffset, showRawFrontmatter],
  );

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
    // v1.4（ADR-086，直抄 read-frog 标注模式无浮条分支）：开启速收模式时，未命中已有已确认概念的
    // 选词松手即暂存待确认概念，绝不弹工具条；若命中同名已确认概念，仍走工具条提示「关联此句 / 另建」。
    if (quickStashMode && onStashFromSelection) {
      const norm = normalizeTerm(selectedText);
      const matchesCertified =
        norm.length > 0 &&
        existingConcepts.some(
          (c) =>
            normalizeTerm(c.name) === norm ||
            c.aliases.some((alias) => normalizeTerm(alias) === norm),
        );
      if (!matchesCertified) {
        sel.removeAllRanges();
        setSelectionAnchor(null);
        closeCard();
        onStashFromSelection({ text: selectedText, lineNo, excerpt });
        return;
      }
    }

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

  const ambiguousByLineTarget = useMemo(() => {
    const map = new Map<string, DocumentAmbiguousWikilink>();
    for (const item of ambiguousWikilinks) {
      const norm = normalizeTerm(item.target);
      if (norm) {
        map.set(`${item.line}::${norm}`, item);
      }
    }
    return map;
  }, [ambiguousWikilinks]);

  const handleSelectAmbiguousWikilink = (item: DocumentAmbiguousWikilink, element: HTMLElement) => {
    if (!containerRef.current) return;
    const domRect = element.getBoundingClientRect();
    const containerRect = containerRef.current.getBoundingClientRect();
    const excerpt = (rawLines[item.line - 1] ?? item.target).trim();
    setSelectionAnchor({
      text: item.target,
      lineNo: item.line,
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

  const pillDeps = {
    activeEntityKey,
    onSelectConcept,
    lineBindingByLine,
    ambiguousByLineTarget,
    onSelectAmbiguousWikilink: handleSelectAmbiguousWikilink,
  };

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
        className={
          showLineNumbers
            ? "grid grid-cols-[40px_1fr] gap-3 px-3 py-1 transition-colors duration-200"
            : "px-4 py-1 transition-colors duration-200"
        }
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
        {showLineNumbers ? (
          <span
            className="select-none text-right tabular-nums"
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
        ) : null}
        <span
          className={
            entry.isCodeLine
              ? "whitespace-pre-wrap break-words font-mono"
              : "whitespace-pre-wrap break-words"
          }
          style={{ color: entry.isCodeLine ? token.colorTextTertiary : token.colorText }}
        >
          {tokenResult.nodes}
        </span>
      </div>
    );
  });

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: 事件委托仅用于鼠标点击行内标注词固定浮卡，键盘焦点保留于侧栏列表防破坏选区
    <div
      ref={containerRef}
      onMouseUp={handleMouseUp}
      onMouseMove={handleContainerMouseMove}
      onMouseLeave={handleContainerMouseLeave}
      onClick={pinConceptFromClick}
      className="overflow-x-auto rounded-[10px] py-2.5"
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
      data-testid="document-preview"
    >
      {frontmatter.hasFrontmatter ? (
        <RawFrontmatterToggleBar
          bodyStartLineOffset={frontmatter.bodyStartLineOffset}
          showRawFrontmatter={showRawFrontmatter}
          onToggle={() => setRawToggle({ key: docToggleKey, expanded: !showRawFrontmatter })}
        />
      ) : null}
      {renderedLines}

      {onCreateFromSelection ? (
        <SelectionToolbar
          anchor={selectionAnchor}
          existingConcepts={existingConcepts}
          isLinking={isLinkingExisting}
          isStashing={isStashingPending}
          linkError={linkExistingError}
          onClose={() => setSelectionAnchor(null)}
          onStashSelection={onStashFromSelection}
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

      {hoverCardEnabled &&
      documentId &&
      onOpenCertifiedDrawer &&
      onOpenPendingDrawer &&
      onOpenInGraph ? (
        <ConceptHoverCard
          target={hoverTarget}
          line={hoverTarget ? (rawLines[hoverTarget.lineNo - 1]?.trim() ?? "") : ""}
          concepts={existingConcepts}
          documentHash={documentHash}
          onManageEvidence={onManageEvidence}
          documentId={documentId}
          onMouseEnter={cancelHoverClose}
          onMouseLeave={scheduleHoverClose}
          onClose={closeCard}
          onOpenCertifiedDrawer={onOpenCertifiedDrawer}
          onOpenPendingDrawer={onOpenPendingDrawer}
          onOpenInGraph={onOpenInGraph}
        />
      ) : null}
    </div>
  );
}
