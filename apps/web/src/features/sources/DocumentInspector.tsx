import { SidePanel } from "@/components/shell/SidePanel";
import type { DocumentResolvedDomain, Domain } from "@cheeses/shared";
import { DocumentAuthorSection } from "./DocumentAuthorSection";
import type { DocumentConceptDrawerTarget } from "./DocumentConceptDrawerHost";
import { DocumentFrontmatterSection } from "./DocumentFrontmatterSection";
import { DocumentMentionedConceptsPanel } from "./DocumentMentionedConceptsPanel";
import { DocumentReferencesSection } from "./DocumentReferencesSection";
import type { DocumentMentionEntry } from "./document-mentions";

export interface DocumentInspectorProps {
  documentId: string;
  authorUserId: string | null | undefined;
  contentMarkdown: string;
  relativePath: string;
  libraryName: string;
  sourceTags: string[];
  resolvedDomains: DocumentResolvedDomain[];
  customDomains: Domain[];
  domainTogglePendingId: string | null;
  onOpenZone: (zoneId: string) => void;
  onToggleDocumentDomain: (domain: Domain, nextLinked: boolean) => void;
  enrichedMentions: DocumentMentionEntry[];
  pendingMentions: DocumentMentionEntry[];
  certifiedMentions: DocumentMentionEntry[];
  activeEntityKey: string | null;
  activeLineIndex: number;
  docCertifiedEntityById: Map<string, { entityKey: string; colorIndex: number; name: string }>;
  onSelectConceptEntity: (entityKey: string, clickedLineNo?: number) => void;
  onClearHighlight: () => void;
  onRejectPending: (pendingKey: string) => void;
  isRejecting: boolean;
  onOpenEditDrawer: (target: DocumentConceptDrawerTarget) => void;
  onJumpLineIndex: (index: number) => void;
  onOpenFullConcept: (entry: DocumentMentionEntry) => void;
  onOpenInGraph: (conceptId: string) => void;
  onOpenDocument?: (documentId: string, lineNo?: number) => void;
  onJumpCurrentLine?: (lineNo: number) => void;
  onRunDiscovery: () => void;
  isDiscovering: boolean;
}

/**
 * 文档详情右侧检查器编排组件（M37 Step 0 纯拆自 `DocumentDetailView.tsx`）：
 * 统一装配文档归属、归一化属性与本文概念分区，不改既有交互行为。
 */
export function DocumentInspector({
  documentId,
  authorUserId,
  contentMarkdown,
  relativePath,
  libraryName,
  sourceTags,
  resolvedDomains,
  customDomains,
  domainTogglePendingId,
  onOpenZone,
  onToggleDocumentDomain,
  enrichedMentions,
  pendingMentions,
  certifiedMentions,
  activeEntityKey,
  activeLineIndex,
  docCertifiedEntityById,
  onSelectConceptEntity,
  onClearHighlight,
  onRejectPending,
  isRejecting,
  onOpenEditDrawer,
  onJumpLineIndex,
  onOpenFullConcept,
  onOpenInGraph,
  onOpenDocument,
  onJumpCurrentLine,
  onRunDiscovery,
  isDiscovering,
}: DocumentInspectorProps) {
  return (
    <SidePanel ariaLabel="文档信息与操作">
      <DocumentAuthorSection documentId={documentId} authorUserId={authorUserId} />
      <DocumentFrontmatterSection contentMarkdown={contentMarkdown} />
      <DocumentReferencesSection
        documentId={documentId}
        onOpenDocument={onOpenDocument}
        onJumpCurrentLine={onJumpCurrentLine}
      />
      <DocumentMentionedConceptsPanel
        relativePath={relativePath}
        libraryName={libraryName}
        sourceTags={sourceTags}
        resolvedDomains={resolvedDomains}
        customDomains={customDomains}
        domainTogglePendingId={domainTogglePendingId}
        onOpenZone={onOpenZone}
        onToggleDocumentDomain={onToggleDocumentDomain}
        enrichedMentions={enrichedMentions}
        pendingMentions={pendingMentions}
        certifiedMentions={certifiedMentions}
        activeEntityKey={activeEntityKey}
        activeLineIndex={activeLineIndex}
        docCertifiedEntityById={docCertifiedEntityById}
        onSelectConceptEntity={onSelectConceptEntity}
        onClearHighlight={onClearHighlight}
        onRejectPending={onRejectPending}
        isRejecting={isRejecting}
        onOpenEditDrawer={onOpenEditDrawer}
        onJumpLineIndex={onJumpLineIndex}
        onOpenFullConcept={onOpenFullConcept}
        onOpenInGraph={onOpenInGraph}
        onRunDiscovery={onRunDiscovery}
        isDiscovering={isDiscovering}
      />
    </SidePanel>
  );
}
