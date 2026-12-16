import {
  type DocumentAmbiguousWikilink,
  type DocumentResolvedLink,
  normalizeTerm,
} from "@cheeses/shared";
import { theme } from "antd";
import { type MouseEvent as ReactMouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { ConceptHoverCard } from "./ConceptHoverCard";
import { RawFrontmatterToggleBar } from "./DocumentFrontmatterSection";
import { DocumentReadingLine } from "./DocumentReadingLine";
import {
  type ExistingConceptOption,
  type SelectionAnchor,
  SelectionToolbar,
} from "./SelectionToolbar";
import { buildDocumentLinksByLine, openResolvedDocumentLink } from "./document-link-pill";
import { isLineInFrontmatter, parseFrontmatterPreview } from "./frontmatter-preview";
import { buildAmbiguousWikilinkAnchor, resolvePreviewMouseUpSelection } from "./preview-selection";
import { useConceptHoverCard } from "./useConceptHoverCard";
import { renderLineTokens } from "./wikilink-pill";
import {
  type DocumentConceptTokenInfo,
  type PlainTextConceptTarget,
  type TextSelectionCreatePayload,
  buildPlainTextMatcher,
  buildPreviewLineEntries,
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
  documentLinks?: DocumentResolvedLink[];
  onOpenDocument?: (documentId: string, lineNo?: number) => void;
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

function PreviewOverlays({
  selectionAnchor,
  existingConcepts,
  isLinkingExisting,
  isStashingPending,
  linkExistingError,
  onClearSelection,
  onStashFromSelection,
  onCreateFromSelection,
  onInspectExistingFromSelection,
  onLinkExistingFromSelection,
  hoverCardEnabled,
  documentId,
  documentHash,
  onManageEvidence,
  hoverTarget,
  rawLines,
  cancelHoverClose,
  scheduleHoverClose,
  closeCard,
  onOpenCertifiedDrawer,
  onOpenPendingDrawer,
  onOpenInGraph,
}: {
  selectionAnchor: SelectionAnchor | null;
  existingConcepts: ExistingConceptOption[];
  isLinkingExisting: boolean;
  isStashingPending: boolean;
  linkExistingError: string | null;
  onClearSelection: () => void;
  onStashFromSelection?: (payload: TextSelectionCreatePayload) => void;
  onCreateFromSelection?: (payload: TextSelectionCreatePayload) => void;
  onInspectExistingFromSelection?: (conceptId: string, lineNo: number) => void;
  onLinkExistingFromSelection?: WikilinkMarkdownPreviewProps["onLinkExistingFromSelection"];
  hoverCardEnabled: boolean;
  documentId?: string;
  documentHash?: string;
  onManageEvidence?: (id: string) => void;
  hoverTarget: ReturnType<typeof useConceptHoverCard>["hoverTarget"];
  rawLines: readonly string[];
  cancelHoverClose: () => void;
  scheduleHoverClose: () => void;
  closeCard: () => void;
  onOpenCertifiedDrawer?: (conceptId: string, name: string, lineNo: number) => void;
  onOpenPendingDrawer?: (pendingKey: string, name: string, lineNo: number) => void;
  onOpenInGraph?: (conceptId: string) => void;
}) {
  return (
    <>
      {onCreateFromSelection ? (
        <SelectionToolbar
          anchor={selectionAnchor}
          existingConcepts={existingConcepts}
          isLinking={isLinkingExisting}
          isStashing={isStashingPending}
          linkError={linkExistingError}
          onClose={onClearSelection}
          onStashSelection={onStashFromSelection}
          onCreateConcept={onCreateFromSelection}
          onInspectExistingConcept={(conceptId, lineNo) => {
            onInspectExistingFromSelection?.(conceptId, lineNo);
          }}
          onLinkExistingConcept={async (params) => {
            const ok = await onLinkExistingFromSelection?.(params);
            if (ok !== false) {
              window.getSelection()?.removeAllRanges();
              onClearSelection();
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
    </>
  );
}

export function WikilinkMarkdownPreview({
  documentId,
  documentHash,
  onManageEvidence,
  content,
  targetConceptMap,
  lineBindingByLine,
  ambiguousWikilinks = [],
  documentLinks = [],
  onOpenDocument,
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
    const nextAnchor = resolvePreviewMouseUpSelection({
      event,
      container: containerRef.current,
      rawLines,
      quickStashMode,
      existingConcepts,
      onCreateFromSelection,
      onStashFromSelection,
      onCloseHoverCard: closeCard,
    });
    if (nextAnchor !== undefined) {
      setSelectionAnchor(nextAnchor);
    }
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
    const anchor = buildAmbiguousWikilinkAnchor(item, element, containerRef.current, rawLines);
    if (anchor) setSelectionAnchor(anchor);
  };

  const documentLinksByLine = useMemo(
    () => buildDocumentLinksByLine(documentLinks),
    [documentLinks],
  );

  const pillDeps = {
    activeEntityKey,
    onSelectConcept,
    lineBindingByLine,
    ambiguousByLineTarget,
    onSelectAmbiguousWikilink: handleSelectAmbiguousWikilink,
    documentLinksByLine,
    onOpenDocumentLink: onOpenDocument
      ? (link: DocumentResolvedLink) => openResolvedDocumentLink(link, onOpenDocument)
      : undefined,
  };

  const renderedLines = entries.map((entry) => {
    const tokenResult = entry.isCodeLine
      ? { nodes: [entry.text || "\u00A0"], matchedActiveColorIndex: null }
      : renderLineTokens(entry.text, entry.lineNo, targetConceptMap, plainTextMatcher, pillDeps);

    return (
      <DocumentReadingLine
        key={`line-${entry.lineNo}`}
        lineNo={entry.lineNo}
        isCodeLine={entry.isCodeLine}
        nodes={tokenResult.nodes}
        matchedActiveColorIndex={tokenResult.matchedActiveColorIndex}
        isFocusedLine={Boolean(focusedLine && entry.lineNo === focusedLine)}
        showLineNumbers={showLineNumbers}
      />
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

      <PreviewOverlays
        selectionAnchor={selectionAnchor}
        existingConcepts={existingConcepts}
        isLinkingExisting={isLinkingExisting}
        isStashingPending={isStashingPending}
        linkExistingError={linkExistingError}
        onClearSelection={() => setSelectionAnchor(null)}
        onStashFromSelection={onStashFromSelection}
        onCreateFromSelection={onCreateFromSelection}
        onInspectExistingFromSelection={onInspectExistingFromSelection}
        onLinkExistingFromSelection={onLinkExistingFromSelection}
        hoverCardEnabled={hoverCardEnabled}
        documentId={documentId}
        documentHash={documentHash}
        onManageEvidence={onManageEvidence}
        hoverTarget={hoverTarget}
        rawLines={rawLines}
        cancelHoverClose={cancelHoverClose}
        scheduleHoverClose={scheduleHoverClose}
        closeCard={closeCard}
        onOpenCertifiedDrawer={onOpenCertifiedDrawer}
        onOpenPendingDrawer={onOpenPendingDrawer}
        onOpenInGraph={onOpenInGraph}
      />
    </div>
  );
}
