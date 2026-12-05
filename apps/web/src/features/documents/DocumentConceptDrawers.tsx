import type { Dispatch, SetStateAction } from "react";
import {
  DocumentConceptDrawerHost,
  type DocumentConceptDrawerTarget,
} from "./DocumentConceptDrawerHost";

export interface DocumentConceptDrawersProps {
  drawerTarget: DocumentConceptDrawerTarget | null;
  setActiveEntityKey: (entityKey: string | null) => void;
  setActiveLineIndex: (index: number) => void;
  setDrawerTarget: Dispatch<SetStateAction<DocumentConceptDrawerTarget | null>>;
  documentId: string;
  documentRelativePath: string;
  documentContentHash: string;
  libraryName: string;
  sourceTags: string[];
  onSelectDocument?: (documentId: string) => void;
  onOpenCertifiedConcept: (conceptId: string) => void;
  onOpenPendingConcept: (pendingKey: string) => void;
  onOpenInGraph: (conceptId: string) => void;
}

/**
 * 文档详情抽屉宿主胶水层（从 DocumentDetailView 拆出保持单组件 ≤400 行）：
 * 集中承载抽屉「快捷新建 / 待确认转正 / 改名同步 / 概念切换」的 setState 回调，
 * 父组件只传状态值、状态写入器与页面级导航回调，抽屉内交互行为零变化。
 */
export function DocumentConceptDrawers({
  drawerTarget,
  setActiveEntityKey,
  setActiveLineIndex,
  setDrawerTarget,
  documentId,
  documentRelativePath,
  documentContentHash,
  libraryName,
  sourceTags,
  onSelectDocument,
  onOpenCertifiedConcept,
  onOpenPendingConcept,
  onOpenInGraph,
}: DocumentConceptDrawersProps) {
  return (
    <DocumentConceptDrawerHost
      drawerTarget={drawerTarget}
      onClose={() => setDrawerTarget(null)}
      documentId={documentId}
      documentRelativePath={documentRelativePath}
      documentContentHash={documentContentHash}
      libraryName={libraryName}
      sourceTags={sourceTags}
      onSelectDocument={(targetDocId) => onSelectDocument?.(targetDocId)}
      onOpenCertifiedConcept={(conceptId) => {
        setDrawerTarget(null);
        onOpenCertifiedConcept(conceptId);
      }}
      onOpenPendingConcept={(pendingKey) => {
        setDrawerTarget(null);
        onOpenPendingConcept(pendingKey);
      }}
      onOpenInGraph={onOpenInGraph}
      onQuickCreated={(conceptId, conceptName, lineNo) => {
        const nextEntityKey = `certified::${conceptId}`;
        setActiveEntityKey(nextEntityKey);
        setActiveLineIndex(0);
        setDrawerTarget({
          kind: "certified",
          entityKey: nextEntityKey,
          conceptId,
          name: conceptName,
          lineNo,
        });
      }}
      onPendingConfirmed={(conceptId, conceptName, lineNo) => {
        const nextEntityKey = `certified::${conceptId}`;
        setActiveEntityKey(nextEntityKey);
        setDrawerTarget((prev) =>
          prev && prev.kind !== "create"
            ? {
                kind: "certified",
                entityKey: nextEntityKey,
                conceptId,
                name: prev.name || conceptName,
                lineNo: prev.lineNo ?? lineNo,
              }
            : null,
        );
      }}
      onDrawerNameResolved={(resolvedName) => {
        setDrawerTarget((prev) =>
          prev && prev.kind === "certified" && prev.name !== resolvedName
            ? { ...prev, name: resolvedName }
            : prev,
        );
      }}
      onSwitchDrawerConcept={(peerConceptId) => {
        const peerKey = `certified::${peerConceptId}`;
        setDrawerTarget({
          kind: "certified",
          entityKey: peerKey,
          conceptId: peerConceptId,
          name: "概念详情",
          lineNo: null,
        });
      }}
    />
  );
}
