import type { DocumentAmbiguousWikilink, DocumentResolvedLink } from "@cheeses/shared";
import type { DocumentConceptDrawerTarget } from "./DocumentConceptDrawerHost";
import { MarkdownSourcePreview } from "./DocumentFrontmatterSection";
import type { ExistingConceptOption } from "./SelectionToolbar";
import { WikilinkMarkdownPreview } from "./WikilinkMarkdownPreview";
import type { DocumentConceptTokenInfo, PlainTextConceptTarget } from "./wikilink-utils";

export interface DocumentDetailPreviewSectionProps {
  viewMode: "preview" | "source";
  showLineNumbers: boolean;
  quickStashMode: boolean;
  docId: string;
  docRelativePath: string;
  docContentHash: string;
  contentMarkdown: string;
  targetConceptMap: Map<string, DocumentConceptTokenInfo>;
  lineBindingByLine: Map<number, Map<string, DocumentConceptTokenInfo>>;
  ambiguousWikilinks: DocumentAmbiguousWikilink[];
  documentLinks?: DocumentResolvedLink[];
  plainTextConcepts: PlainTextConceptTarget[];
  existingConceptOptions: ExistingConceptOption[];
  docCertifiedEntityById: Map<string, { entityKey: string; colorIndex: number; name: string }>;
  activeEntityKey: string | null;
  focusedLine: number | null;
  /** M41 验收修订：侧栏概念清单导航请求（滚动落定后词旁固定浮卡）。 */
  locateRequest?: { entityKey: string; lineNo: number; nonce: number } | null;
  isLinkingExisting: boolean;
  isStashingPending: boolean;
  linkExistingError: string | null;
  onSelectConcept: (entityKey: string, lineNo: number) => void;
  onSelectDocument?: (documentId: string, lineNo?: number) => void;
  onOpenCertifiedConcept: (conceptId: string) => void;
  onOpenPendingConcept: (pendingKey: string) => void;
  onOpenInGraph: (conceptId: string) => void;
  onStashPending: (payload: {
    name: string;
    relativePath: string;
    contentHash: string;
    lineNo: number;
    excerpt: string;
  }) => void;
  onSetActiveEntityKey: (key: string | null) => void;
  onSetDrawerTarget: (target: DocumentConceptDrawerTarget | null) => void;
  onOpenMentionEditDrawer: (target: DocumentConceptDrawerTarget) => void;
  onLinkExistingFromSelection: (params: {
    conceptId: string;
    addAsAlias: boolean;
    selectedText: string;
    lineNo: number;
    excerpt: string;
  }) => Promise<boolean>;
}

/**
 * 文档正文预览/源码切换区（从 `DocumentDetailView.tsx` 拆出，确保主组件函数 ≤ 200 行）。
 */
export function DocumentDetailPreviewSection({
  viewMode,
  showLineNumbers,
  quickStashMode,
  docId,
  docRelativePath,
  docContentHash,
  contentMarkdown,
  targetConceptMap,
  lineBindingByLine,
  ambiguousWikilinks,
  documentLinks,
  plainTextConcepts,
  existingConceptOptions,
  docCertifiedEntityById,
  activeEntityKey,
  focusedLine,
  locateRequest = null,
  isLinkingExisting,
  isStashingPending,
  linkExistingError,
  onSelectConcept,
  onSelectDocument,
  onOpenCertifiedConcept,
  onOpenPendingConcept,
  onOpenInGraph,
  onStashPending,
  onSetActiveEntityKey,
  onSetDrawerTarget,
  onOpenMentionEditDrawer,
  onLinkExistingFromSelection,
}: DocumentDetailPreviewSectionProps) {
  return (
    <section>
      {viewMode === "source" ? (
        <MarkdownSourcePreview content={contentMarkdown} showLineNumbers={showLineNumbers} />
      ) : (
        <WikilinkMarkdownPreview
          showLineNumbers={showLineNumbers}
          onManageEvidence={onOpenCertifiedConcept}
          documentHash={docContentHash}
          documentId={docId}
          content={contentMarkdown}
          targetConceptMap={targetConceptMap}
          lineBindingByLine={lineBindingByLine}
          ambiguousWikilinks={ambiguousWikilinks}
          documentLinks={documentLinks}
          onOpenDocument={onSelectDocument}
          plainTextConcepts={plainTextConcepts}
          existingConcepts={existingConceptOptions}
          isLinkingExisting={isLinkingExisting}
          isStashingPending={isStashingPending}
          linkExistingError={linkExistingError}
          quickStashMode={quickStashMode}
          activeEntityKey={activeEntityKey}
          focusedLine={focusedLine}
          locateRequest={locateRequest}
          onSelectConcept={onSelectConcept}
          onStashFromSelection={({ text, lineNo, excerpt }) => {
            onStashPending({
              name: text,
              relativePath: docRelativePath,
              contentHash: docContentHash,
              lineNo,
              excerpt,
            });
          }}
          onCreateFromSelection={({ text, lineNo, excerpt, existingConflictName }) => {
            onSetActiveEntityKey(null);
            onSetDrawerTarget({
              kind: "create",
              selectedText: text,
              lineNo,
              excerpt,
              existingConflictName,
            });
          }}
          onOpenCertifiedDrawer={(conceptId, name, lineNo) =>
            onOpenMentionEditDrawer({
              kind: "certified",
              entityKey: `certified::${conceptId}`,
              conceptId,
              name,
              lineNo,
            })
          }
          onOpenPendingDrawer={(pendingKey, name, lineNo) =>
            onOpenMentionEditDrawer({
              kind: "pending",
              entityKey: `pending::${pendingKey}`,
              pendingKey,
              name,
              lineNo,
            })
          }
          onOpenInGraph={onOpenInGraph}
          onOpenCertifiedConcept={onOpenCertifiedConcept}
          onOpenPendingConcept={onOpenPendingConcept}
          onInspectExistingFromSelection={(conceptId, lineNo) => {
            const entityKey = `certified::${conceptId}`;
            if (docCertifiedEntityById.has(conceptId)) {
              onSelectConcept(entityKey, lineNo);
              return;
            }
            const name = existingConceptOptions.find((c) => c.id === conceptId)?.name ?? "概念详情";
            onSetDrawerTarget({ kind: "certified", entityKey, conceptId, name, lineNo });
          }}
          onLinkExistingFromSelection={onLinkExistingFromSelection}
        />
      )}
    </section>
  );
}
