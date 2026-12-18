import {
  type DocumentAmbiguousWikilink,
  type DocumentResolvedLink,
  normalizeTerm,
} from "@cheeses/shared";
import { type MouseEvent as ReactMouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { ConceptHoverCard } from "./ConceptHoverCard";
import type { ExistingConceptOption, SelectionAnchor } from "./SelectionToolbar";
import { buildDocumentLinksByLine, openResolvedDocumentLink } from "./document-link-pill";
import { isLineInFrontmatter, parseFrontmatterPreview } from "./frontmatter-preview";
import { buildPreviewLines, buildPreviewPillDeps } from "./preview-lines";
import { PreviewOverlays } from "./preview-overlays";
import { buildAmbiguousWikilinkAnchor, resolvePreviewMouseUpSelection } from "./preview-selection";
import { classifyReadingLines } from "./reading-line-kind";
import { useConceptHoverCard } from "./useConceptHoverCard";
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
  /**
   * M41 验收修订：侧栏概念清单点击联动请求（entityKey + 目标行 + 递增 nonce）。
   * 正文滚动由 focusedLine 驱动，本组件在滚动落定后在词旁固定浮卡。
   */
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
  /** M41 验收修订：浮卡卡头直达概念详情（保持文档来路返回链路 AC-R5-04）。 */
  onOpenCertifiedConcept?: (conceptId: string) => void;
  onOpenPendingConcept?: (pendingKey: string) => void;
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
  locateRequest = null,
  showLineNumbers = false,
  onSelectConcept,
  onStashFromSelection,
  onCreateFromSelection,
  onInspectExistingFromSelection,
  onLinkExistingFromSelection,
  onOpenCertifiedDrawer,
  onOpenPendingDrawer,
  onOpenInGraph,
  onOpenCertifiedConcept,
  onOpenPendingConcept,
}: WikilinkMarkdownPreviewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [selectionAnchor, setSelectionAnchor] = useState<SelectionAnchor | null>(null);
  const hoverCardEnabled = Boolean(
    documentId && onOpenCertifiedDrawer && onOpenPendingDrawer && onOpenInGraph,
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

  // 清除高亮（activeEntityKey 归空）时同步收起浮卡，保持清单 / 浮卡 / 正文高亮同一裁决态
  useEffect(() => {
    if (!activeEntityKey) {
      closeCard();
    }
  }, [activeEntityKey, closeCard]);

  const frontmatter = useMemo(() => parseFrontmatterPreview(content), [content]);
  // v3.6.2 / M41：阅读态默认直接进入正文（无常驻原始属性行与切换条，#153）。
  // 仅当行号定位（L<n>）落在前属性行内时临时展开原始行，保留真实行号核对能力。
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

  // M41 验收修订（#151）：侧栏概念清单点击联动——正文平滑滚动由 focusedLine 驱动，
  // 滚动落定后在该行概念词旁固定轻量浮卡；词形不在该行时仅保留滚动与高亮。
  useEffect(() => {
    if (!locateRequest || locateRequest.nonce <= 0) return;
    beginProgrammaticScroll();
    const timer = window.setTimeout(() => {
      const pill = containerRef.current?.querySelector<HTMLElement>(
        `[data-line-no="${locateRequest.lineNo}"] [data-concept-key="${locateRequest.entityKey}"]`,
      );
      if (pill) {
        pinConceptByPill(pill);
      }
    }, 600);
    return () => window.clearTimeout(timer);
  }, [locateRequest, pinConceptByPill, beginProgrammaticScroll]);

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

  const handleSelectAmbiguousWikilink = (item: DocumentAmbiguousWikilink, element: HTMLElement) => {
    const anchor = buildAmbiguousWikilinkAnchor(item, element, containerRef.current, rawLines);
    if (anchor) setSelectionAnchor(anchor);
  };

  const pillDeps = buildPreviewPillDeps({
    ambiguousWikilinks,
    documentLinks,
    onOpenDocument,
    activeEntityKey,
    onSelectConcept,
    lineBindingByLine,
    onSelectAmbiguousWikilink: handleSelectAmbiguousWikilink,
  });

  const lineClassInfos = useMemo(
    () =>
      classifyReadingLines(
        entries.map((entry) => entry.text),
        (index) => entries[index]?.isCodeLine === true,
      ),
    [entries],
  );

  const renderedLines = buildPreviewLines(entries, lineClassInfos, {
    targetConceptMap,
    plainTextMatcher,
    pillDeps,
    focusedLine,
    showLineNumbers,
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
        onOpenCertifiedConcept={onOpenCertifiedConcept}
        onOpenPendingConcept={onOpenPendingConcept}
      />
    </div>
  );
}
