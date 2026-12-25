import type { DocumentAmbiguousWikilink, DocumentResolvedLink } from "@cheeses/shared";
import { type MouseEvent as ReactMouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { DocumentReadingLine } from "./DocumentReadingLine";
import { RichMarkdownBlocks } from "./RichMarkdownBlocks";
import type { ExistingConceptOption, SelectionAnchor } from "./SelectionToolbar";
import { isLineInFrontmatter, parseFrontmatterPreview } from "./frontmatter-preview";
import { buildPreviewPillDeps } from "./preview-lines";
import { PreviewOverlays } from "./preview-overlays";
import { buildAmbiguousWikilinkAnchor, resolvePreviewMouseUpSelection } from "./preview-selection";
import { parseRichMarkdownBlocks } from "./rich-markdown-pure";
import { useConceptHoverCard } from "./useConceptHoverCard";
import {
  type DocumentConceptTokenInfo,
  type PlainTextConceptTarget,
  type TextSelectionCreatePayload,
  buildPlainTextMatcher,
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
  locateRequest?: { entityKey: string; lineNo: number; nonce: number } | null;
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
  onOpenCertifiedConcept?: (conceptId: string) => void;
  onOpenPendingConcept?: (pendingKey: string) => void;
}

export function WikilinkMarkdownPreview(props: WikilinkMarkdownPreviewProps) {
  const { content, focusedLine, locateRequest = null, activeEntityKey } = props;
  const showLineNumbers = props.showLineNumbers ?? false;
  const existingConcepts = props.existingConcepts ?? [];
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [selectionAnchor, setSelectionAnchor] = useState<SelectionAnchor | null>(null);
  const hoverCardEnabled = Boolean(
    props.documentId &&
      props.onOpenCertifiedDrawer &&
      props.onOpenPendingDrawer &&
      props.onOpenInGraph,
  );
  const {
    hoverTarget,
    closeCard,
    beginProgrammaticScroll,
    cancelHoverClose,
    scheduleHoverClose,
    handleContainerMouseMove,
    handleContainerMouseLeave,
    pinConceptFromClick,
    pinConceptByPill,
  } = useConceptHoverCard({
    enabled: hoverCardEnabled,
    hasSelectionAnchor: selectionAnchor !== null,
  });

  useEffect(() => {
    if (!activeEntityKey) closeCard();
  }, [activeEntityKey, closeCard]);

  const frontmatter = useMemo(() => parseFrontmatterPreview(content), [content]);
  const showRawFrontmatter =
    !frontmatter.hasFrontmatter || isLineInFrontmatter(frontmatter, focusedLine);

  useEffect(() => {
    if (!focusedLine || focusedLine < 1) return;
    beginProgrammaticScroll();
    const target = containerRef.current?.querySelector<HTMLElement>(
      `[data-line-no="${focusedLine}"]`,
    );
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [focusedLine, beginProgrammaticScroll]);

  useEffect(() => {
    if (!locateRequest || locateRequest.nonce <= 0) return;
    beginProgrammaticScroll();
    const timer = window.setTimeout(() => {
      const pill = containerRef.current?.querySelector<HTMLElement>(
        `[data-line-no="${locateRequest.lineNo}"] [data-concept-key="${locateRequest.entityKey}"]`,
      );
      if (pill) pinConceptByPill(pill);
    }, 600);
    return () => window.clearTimeout(timer);
  }, [locateRequest, pinConceptByPill, beginProgrammaticScroll]);

  const rawLines = useMemo(() => content.replace(/\r\n/g, "\n").split("\n"), [content]);
  const plainTextMatcher = useMemo(
    () => buildPlainTextMatcher(props.plainTextConcepts),
    [props.plainTextConcepts],
  );
  const bodyBlocks = useMemo(() => {
    const offset = frontmatter.hasFrontmatter ? frontmatter.bodyStartLineOffset : 0;
    const bodyMarkdown = offset > 0 ? rawLines.slice(offset).join("\n") : content;
    return parseRichMarkdownBlocks(bodyMarkdown, offset);
  }, [content, rawLines, frontmatter.hasFrontmatter, frontmatter.bodyStartLineOffset]);

  const handleMouseUp = (event: ReactMouseEvent<HTMLDivElement>) => {
    const nextAnchor = resolvePreviewMouseUpSelection({
      event,
      container: containerRef.current,
      rawLines,
      quickStashMode: props.quickStashMode ?? false,
      existingConcepts,
      onCreateFromSelection: props.onCreateFromSelection,
      onStashFromSelection: props.onStashFromSelection,
      onCloseHoverCard: closeCard,
    });
    if (nextAnchor !== undefined) setSelectionAnchor(nextAnchor);
  };

  const handleSelectAmbiguousWikilink = (item: DocumentAmbiguousWikilink, element: HTMLElement) => {
    const anchor = buildAmbiguousWikilinkAnchor(item, element, containerRef.current, rawLines);
    if (anchor) setSelectionAnchor(anchor);
  };

  const pillDeps = buildPreviewPillDeps({
    ambiguousWikilinks: props.ambiguousWikilinks ?? [],
    documentLinks: props.documentLinks ?? [],
    onOpenDocument: props.onOpenDocument,
    activeEntityKey,
    onSelectConcept: props.onSelectConcept,
    lineBindingByLine: props.lineBindingByLine,
    onSelectAmbiguousWikilink: handleSelectAmbiguousWikilink,
  });

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: 事件委托仅用于鼠标点击行内标注词固定浮卡，键盘焦点保留于侧栏列表防破坏选区
    <div
      ref={containerRef}
      onMouseUp={handleMouseUp}
      onMouseMove={handleContainerMouseMove}
      onMouseLeave={handleContainerMouseLeave}
      onClick={pinConceptFromClick}
      className="overflow-x-auto py-2.5"
      data-testid="document-preview"
    >
      {frontmatter.hasFrontmatter && showRawFrontmatter
        ? rawLines.slice(0, frontmatter.bodyStartLineOffset).map((text, idx) => {
            const lineNo = idx + 1;
            return (
              <DocumentReadingLine
                key={`fm-${lineNo}`}
                lineNo={lineNo}
                isCodeLine
                nodes={[text || "\u00A0"]}
                matchedActiveColorIndex={null}
                isFocusedLine={Boolean(focusedLine && lineNo === focusedLine)}
                showLineNumbers={showLineNumbers}
              />
            );
          })
        : null}

      <RichMarkdownBlocks
        blocks={bodyBlocks}
        inlineCtx={{ targetConceptMap: props.targetConceptMap, plainTextMatcher, pillDeps }}
        focusedLine={focusedLine}
        showLineNumbers={showLineNumbers}
      />

      <PreviewOverlays
        selectionAnchor={selectionAnchor}
        existingConcepts={existingConcepts}
        isLinkingExisting={props.isLinkingExisting ?? false}
        isStashingPending={props.isStashingPending ?? false}
        linkExistingError={props.linkExistingError ?? null}
        onClearSelection={() => setSelectionAnchor(null)}
        onStashFromSelection={props.onStashFromSelection}
        onCreateFromSelection={props.onCreateFromSelection}
        onInspectExistingFromSelection={props.onInspectExistingFromSelection}
        onLinkExistingFromSelection={props.onLinkExistingFromSelection}
        hoverCardEnabled={hoverCardEnabled}
        documentId={props.documentId}
        documentHash={props.documentHash}
        onManageEvidence={props.onManageEvidence}
        hoverTarget={hoverTarget}
        rawLines={rawLines}
        cancelHoverClose={cancelHoverClose}
        scheduleHoverClose={scheduleHoverClose}
        closeCard={closeCard}
        onOpenCertifiedDrawer={props.onOpenCertifiedDrawer}
        onOpenPendingDrawer={props.onOpenPendingDrawer}
        onOpenInGraph={props.onOpenInGraph}
        onOpenCertifiedConcept={props.onOpenCertifiedConcept}
        onOpenPendingConcept={props.onOpenPendingConcept}
      />
    </div>
  );
}
