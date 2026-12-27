import type { ConceptDetailResponse, PendingConceptDetailResponse } from "@cheeses/shared";
import { ArrowUpRight, Pencil, Share2, Unlink } from "lucide-react";
import { type ReactNode, type RefObject, useLayoutEffect, useState } from "react";
import type { ConceptHoverTarget } from "./useConceptHoverCard";

export interface CardHeaderActionItem {
  readonly key: string;
  readonly testId: string;
  readonly title: string;
  readonly ariaLabel: string;
  readonly icon: ReactNode;
  readonly loading?: boolean;
  readonly onClick: () => void;
}

export function useHoverCardPosition(
  target: ConceptHoverTarget | null,
  contentVersion: string,
  cardRef: RefObject<HTMLElement | null>,
) {
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: target?.rect.left ?? 12,
    top: (target?.rect.bottom ?? 12) + 8,
  });
  useLayoutEffect(() => {
    void contentVersion;
    if (!target || !cardRef.current) return;
    const margin = 12;
    const box = cardRef.current.getBoundingClientRect();
    let left = target.rect.left;
    if (left + box.width > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - box.width - margin);
    }
    if (left < margin) left = margin;
    const above = target.rect.top - box.height - 8;
    let top = above >= margin ? above : target.rect.bottom + 8;
    if (top + box.height > window.innerHeight - margin) {
      top = Math.max(margin, window.innerHeight - box.height - margin);
    }
    setPos({ left, top });
  }, [target, contentVersion, cardRef]);
  return pos;
}

export function buildHoverCardHeaderActions(params: {
  target: ConceptHoverTarget;
  certifiedDetail?: ConceptDetailResponse;
  pendingDetail?: PendingConceptDetailResponse;
  canRemoveEvidence?: boolean;
  isRemovingEvidence?: boolean;
  onRemoveEvidence?: () => void;
  onClose: () => void;
  onOpenCertifiedDrawer: (conceptId: string, name: string, lineNo: number) => void;
  onOpenPendingDrawer: (pendingKey: string, name: string, lineNo: number) => void;
  onOpenInGraph: (conceptId: string) => void;
  onOpenCertifiedConcept?: (conceptId: string) => void;
  onOpenPendingConcept?: (pendingKey: string) => void;
}): CardHeaderActionItem[] {
  const { target, certifiedDetail, pendingDetail, onClose } = params;
  const actions: CardHeaderActionItem[] = [];
  if (target.kind === "certified" && certifiedDetail) {
    const c = certifiedDetail.concept;
    actions.push({
      key: "edit",
      testId: "hover-card-edit-btn",
      title: "编辑",
      ariaLabel: "编辑",
      icon: <Pencil />,
      onClick: () => {
        onClose();
        params.onOpenCertifiedDrawer(c.id, c.name, target.lineNo);
      },
    });
    if (params.onOpenCertifiedConcept) {
      const openCertified = params.onOpenCertifiedConcept;
      actions.push({
        key: "detail",
        testId: "hover-card-detail-btn",
        title: "打开概念详情",
        ariaLabel: "打开概念详情",
        icon: <ArrowUpRight />,
        onClick: () => {
          onClose();
          openCertified(c.id);
        },
      });
    }
    actions.push({
      key: "graph",
      testId: "hover-card-graph-btn",
      title: "图谱",
      ariaLabel: "图谱",
      icon: <Share2 />,
      onClick: () => {
        onClose();
        params.onOpenInGraph(c.id);
      },
    });
    if (params.canRemoveEvidence && params.onRemoveEvidence) {
      const removeEvidence = params.onRemoveEvidence;
      actions.push({
        key: "remove-evidence",
        testId: "hover-card-remove-evidence-btn",
        title: "移除此处关联",
        ariaLabel: "移除此处关联",
        icon: <Unlink />,
        loading: params.isRemovingEvidence,
        onClick: removeEvidence,
      });
    }
  } else if (target.kind === "pending" && pendingDetail) {
    actions.push({
      key: "edit",
      testId: "hover-card-edit-btn",
      title: "编辑",
      ariaLabel: "编辑",
      icon: <Pencil />,
      onClick: () => {
        onClose();
        params.onOpenPendingDrawer(pendingDetail.pending_key, pendingDetail.name, target.lineNo);
      },
    });
    if (params.onOpenPendingConcept) {
      const openPending = params.onOpenPendingConcept;
      actions.push({
        key: "detail",
        testId: "hover-card-detail-btn",
        title: "打开概念详情",
        ariaLabel: "打开概念详情",
        icon: <ArrowUpRight />,
        onClick: () => {
          onClose();
          openPending(pendingDetail.pending_key);
        },
      });
    }
  }
  return actions;
}
