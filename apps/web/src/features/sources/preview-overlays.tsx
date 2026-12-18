import { ConceptHoverCard } from "./ConceptHoverCard";
import type { ExistingConceptOption, SelectionAnchor } from "./SelectionToolbar";
import { SelectionToolbar } from "./SelectionToolbar";
import type { WikilinkMarkdownPreviewProps } from "./WikilinkMarkdownPreview";
import type { useConceptHoverCard } from "./useConceptHoverCard";
import type { TextSelectionCreatePayload } from "./wikilink-utils";

/**
 * 阅读浮层编排（v3.6.2 / M41 验收修订纯拆自 `WikilinkMarkdownPreview.tsx`，仅拆不改行为）：
 * 划词工具条与概念浮卡两类浮层的统一出口；定位 / 事件隔离逻辑见各自组件。
 */
export function PreviewOverlays({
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
  onOpenCertifiedConcept,
  onOpenPendingConcept,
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
  onOpenCertifiedConcept?: (conceptId: string) => void;
  onOpenPendingConcept?: (pendingKey: string) => void;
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
          onOpenCertifiedConcept={onOpenCertifiedConcept}
          onOpenPendingConcept={onOpenPendingConcept}
        />
      ) : null}
    </>
  );
}
