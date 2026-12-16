import { useMemo, useState } from "react";
import type { DocumentConceptDrawerTarget } from "./DocumentConceptDrawerHost";
import type { DocumentMentionEntry } from "./document-mentions";
import { useInitialConceptJump } from "./useInitialConceptJump";

export interface UseDocumentLocationParams {
  documentId: string;
  initialLine?: number;
  fromConceptId?: string;
  detailLoaded: boolean;
  enrichedMentions: DocumentMentionEntry[];
}

/**
 * 文档详情页定位与抽屉目标状态管理 Hook（M37 Step 0 纯拆自 `DocumentDetailView.tsx`）：
 * 统一维护当前高亮概念、行号跳转、抽屉目标与初始跳转同步。
 */
export function useDocumentLocation({
  documentId,
  initialLine,
  fromConceptId,
  detailLoaded,
  enrichedMentions,
}: UseDocumentLocationParams) {
  const [activeEntityKey, setActiveEntityKey] = useState<string | null>(null);
  const [activeLineIndex, setActiveLineIndex] = useState(0);
  const [jumpLine, setJumpLine] = useState<number | null>(initialLine ?? null);
  const [drawerTarget, setDrawerTarget] = useState<DocumentConceptDrawerTarget | null>(null);

  useInitialConceptJump({
    documentId,
    initialLine,
    fromConceptId,
    detailLoaded,
    enrichedMentions,
    setJumpLine,
    setActiveEntityKey,
    setActiveLineIndex,
  });

  const activeEntry = useMemo(
    () => enrichedMentions.find((e) => e.entityKey === activeEntityKey) ?? null,
    [enrichedMentions, activeEntityKey],
  );

  const focusedLine = useMemo(() => {
    if (activeEntry?.lines.length) {
      const clampedIdx = Math.min(activeLineIndex, activeEntry.lines.length - 1);
      return activeEntry.lines[clampedIdx] ?? activeEntry.lines[0] ?? null;
    }
    return drawerTarget?.lineNo ?? jumpLine;
  }, [activeEntry, activeLineIndex, drawerTarget, jumpLine]);

  const handleSelectConceptEntity = (entityKey: string, clickedLineNo?: number) => {
    const entry = enrichedMentions.find((e) => e.entityKey === entityKey);
    if (!entry) return;

    if (activeEntityKey === entityKey && clickedLineNo === undefined) {
      setActiveEntityKey(null);
      setActiveLineIndex(0);
      setJumpLine(null);
      return;
    }

    setActiveEntityKey(entityKey);
    if (clickedLineNo !== undefined) {
      const idx = entry.lines.indexOf(clickedLineNo);
      setActiveLineIndex(idx >= 0 ? idx : 0);
    } else {
      setActiveLineIndex(0);
    }
  };

  const openMentionEditDrawer = (target: DocumentConceptDrawerTarget) => {
    if (target.kind !== "create") {
      setActiveEntityKey(target.entityKey);
      setActiveLineIndex(0);
    }
    setDrawerTarget(target);
  };

  const clearHighlight = () => {
    setActiveEntityKey(null);
    setActiveLineIndex(0);
    setJumpLine(null);
  };

  const clearRejectedPending = (rejectedPendingKey: string) => {
    const rejectedKey = `pending::${rejectedPendingKey}`;
    setActiveEntityKey((prev) => (prev === rejectedKey ? null : prev));
    setDrawerTarget((prev) =>
      prev?.kind === "pending" && prev.pendingKey === rejectedPendingKey ? null : prev,
    );
  };

  return {
    activeEntityKey,
    setActiveEntityKey,
    activeLineIndex,
    setActiveLineIndex,
    jumpLine,
    setJumpLine,
    drawerTarget,
    setDrawerTarget,
    focusedLine,
    handleSelectConceptEntity,
    openMentionEditDrawer,
    clearHighlight,
    clearRejectedPending,
  };
}
