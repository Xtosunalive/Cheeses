import { FreshnessDot } from "@/features/glossary";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { useQuery } from "@tanstack/react-query";
import { Button, Spin, Tooltip, Typography, theme } from "antd";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ConceptHoverCardCertifiedSection } from "./ConceptHoverCardCertifiedSection";
import { ConceptHoverCardPendingSection } from "./ConceptHoverCardPendingSection";
import { useHoverEvidenceAction } from "./HoverEvidence";
import type { ExistingConceptOption } from "./SelectionToolbar";
import {
  type CardHeaderActionItem,
  buildHoverCardHeaderActions,
  useHoverCardPosition,
} from "./concept-hover-card-helpers";
import type { ConceptHoverTarget } from "./useConceptHoverCard";

/**
 * 悬停/点击概念浮卡（v3.13 W5 对齐 Cheeses-Mono 原型）：
 * - 第一行右对齐独立工具栏：最多 4 个圆形细边框纯图标按钮（编辑 / 详情 / 图谱 / 移除此处关联）；
 * - 第二行大号加粗概念标题（待确认左侧 8px 琥珀点；已确认异常鲜度紧随 FreshnessDot）；
 * - 已确认态：极简简介、圆润关系胶囊与异常出处兜底；待确认态：由 PendingSection 承载。
 */
export interface ConceptHoverCardProps {
  readonly target: ConceptHoverTarget | null;
  readonly documentId: string;
  readonly documentHash?: string;
  readonly line: string;
  readonly concepts: ExistingConceptOption[];
  readonly onManageEvidence?: (id: string) => void;
  readonly onMouseEnter: () => void;
  readonly onMouseLeave: () => void;
  readonly onClose: () => void;
  readonly onOpenCertifiedDrawer: (conceptId: string, name: string, lineNo: number) => void;
  readonly onOpenPendingDrawer: (pendingKey: string, name: string, lineNo: number) => void;
  readonly onOpenInGraph: (conceptId: string) => void;
  readonly onOpenCertifiedConcept?: (conceptId: string) => void;
  readonly onOpenPendingConcept?: (pendingKey: string) => void;
}

function HoverCardToolbar({ actions }: { readonly actions: readonly CardHeaderActionItem[] }) {
  const { token } = theme.useToken();
  if (actions.length === 0) return null;
  return (
    <div className="flex items-center justify-end gap-1.5">
      {actions.map((act) => (
        <Tooltip key={act.key} title={act.title} trigger={["hover", "focus"]}>
          <Button
            type="text"
            size="small"
            shape="circle"
            loading={act.loading}
            aria-label={act.ariaLabel}
            icon={act.icon}
            onClick={act.onClick}
            data-testid={act.testId}
            style={{
              border: `1px solid ${token.colorBorderSecondary}`,
              background: token.colorBgContainer,
            }}
          />
        </Tooltip>
      ))}
    </div>
  );
}

export function ConceptHoverCard(props: ConceptHoverCardProps) {
  const { target, onMouseEnter, onMouseLeave, onClose } = props;
  const { token } = theme.useToken();
  const cardRef = useRef<HTMLElement | null>(null);
  const [rejectConfirmOpen, setRejectConfirmOpen] = useState(false);
  const targetEntityKey = target?.entityKey ?? null;

  useEffect(() => {
    void targetEntityKey;
    setRejectConfirmOpen(false);
  }, [targetEntityKey]);

  const certifiedQuery = useQuery({
    queryKey: queryKeys.conceptDetail(target?.kind === "certified" ? target.ref : "__idle__"),
    queryFn: () => apiClient.getConceptDetail(target!.ref),
    enabled: Boolean(target && target.kind === "certified"),
  });
  const pendingQuery = useQuery({
    queryKey: queryKeys.pendingConceptDetail(target?.kind === "pending" ? target.ref : "__idle__"),
    queryFn: () => apiClient.getPendingConceptDetail(target!.ref),
    enabled: Boolean(target && target.kind === "pending"),
  });

  const certifiedDetail = target?.kind === "certified" ? certifiedQuery.data : undefined;
  const pendingDetail = target?.kind === "pending" ? pendingQuery.data : undefined;
  const { canRemove, isRemoving, removeEvidence, needsManageFallback } = useHoverEvidenceAction({
    detail: certifiedDetail,
    documentId: props.documentId,
    documentHash: props.documentHash,
    lineNo: target?.lineNo ?? 0,
    line: props.line,
    concepts: props.concepts,
    onClose,
  });

  const contentVersion =
    target?.kind === "certified"
      ? `${certifiedQuery.dataUpdatedAt}:${certifiedQuery.isLoading}:${canRemove}:${needsManageFallback}`
      : `${pendingQuery.dataUpdatedAt}:${pendingQuery.isLoading}`;
  const pos = useHoverCardPosition(target, contentVersion, cardRef);

  if (!target || typeof document === "undefined") return null;

  const isLoading = target.kind === "certified" ? certifiedQuery.isLoading : pendingQuery.isLoading;
  const headerActions = buildHoverCardHeaderActions({
    target,
    certifiedDetail,
    pendingDetail,
    canRemoveEvidence: canRemove,
    isRemovingEvidence: isRemoving,
    onRemoveEvidence: removeEvidence,
    onClose,
    onOpenCertifiedDrawer: props.onOpenCertifiedDrawer,
    onOpenPendingDrawer: props.onOpenPendingDrawer,
    onOpenInGraph: props.onOpenInGraph,
    onOpenCertifiedConcept: props.onOpenCertifiedConcept,
    onOpenPendingConcept: props.onOpenPendingConcept,
  });

  return createPortal(
    <aside
      ref={cardRef}
      aria-label="概念浮卡"
      data-testid="concept-hover-card"
      data-concept-kind={target.kind}
      data-pinned={target.pinned ? "true" : "false"}
      style={{
        position: "fixed",
        left: pos.left,
        top: pos.top,
        width: 380,
        maxHeight: "calc(100vh - 24px)",
        overflowY: "auto",
        maxWidth: "calc(100vw - 24px)",
        zIndex: 1060,
        background: token.colorBgElevated,
        border: `1px solid ${token.colorBorderSecondary}`,
        boxShadow: token.boxShadowSecondary,
        color: token.colorText,
      }}
      className="space-y-3 rounded-[14px] p-5"
      onMouseEnter={onMouseEnter}
      onMouseMove={(e) => {
        e.stopPropagation();
        onMouseEnter();
      }}
      onMouseLeave={() => {
        if (!rejectConfirmOpen) onMouseLeave();
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onMouseUp={(e) => e.stopPropagation()}
    >
      <HoverCardToolbar actions={headerActions} />

      <div className="flex min-w-0 items-center gap-2">
        {target.kind === "pending" ? (
          <span
            aria-hidden="true"
            className="h-2 w-2 shrink-0 rounded-full"
            style={{ background: token.colorWarning }}
          />
        ) : null}
        <Typography.Title level={4} ellipsis className="m-0 min-w-0">
          {certifiedDetail?.concept.name ?? pendingDetail?.name ?? "加载中..."}
        </Typography.Title>
        {certifiedDetail?.freshness && certifiedDetail.freshness !== "fresh" ? (
          <FreshnessDot freshness={certifiedDetail.freshness} />
        ) : null}
      </div>

      {isLoading ? (
        <div className="flex justify-center py-4">
          <Spin size="small" />
        </div>
      ) : certifiedDetail ? (
        <ConceptHoverCardCertifiedSection
          detail={certifiedDetail}
          needsManageFallback={needsManageFallback}
          onManageEvidence={props.onManageEvidence}
          onClose={onClose}
        />
      ) : pendingDetail ? (
        <ConceptHoverCardPendingSection
          key={pendingDetail.pending_key}
          detail={pendingDetail}
          targetLineNo={target.lineNo}
          onMouseEnter={onMouseEnter}
          onClose={onClose}
          onOpenPendingDrawer={props.onOpenPendingDrawer}
          onRejectConfirmOpenChange={setRejectConfirmOpen}
        />
      ) : (
        <Typography.Text type="secondary">未找到对应概念详情，可能已被处理。</Typography.Text>
      )}
    </aside>,
    document.body,
  );
}
