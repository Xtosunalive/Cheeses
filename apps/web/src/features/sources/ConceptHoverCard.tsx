import { Button, Popconfirm, Spin, Tooltip, Typography, theme } from "antd";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ConceptHoverCardCertifiedSection } from "./ConceptHoverCardCertifiedSection";
import { ConceptHoverCardPendingSection } from "./ConceptHoverCardPendingSection";
import { useHoverEvidenceAction } from "./HoverEvidence";
import type { ExistingConceptOption } from "./SelectionToolbar";
import {
  type CardHeaderActionItem,
  HoverCardTitleRow,
  buildHoverCardHeaderActions,
  buildHoverCardStyle,
  getHoverCardPopupContainer,
  useHoverCardPosition,
  useHoverCardQueries,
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

function HoverCardToolbar({
  actions,
  openConfirmKey,
  onConfirmOpenChange,
  onMouseEnter,
}: {
  readonly actions: readonly CardHeaderActionItem[];
  readonly openConfirmKey: string | null;
  readonly onConfirmOpenChange: (key: string, open: boolean) => void;
  readonly onMouseEnter: () => void;
}) {
  const { token } = theme.useToken();
  if (actions.length === 0) return null;
  return (
    <div className="flex items-center justify-end gap-1.5">
      {actions.map((act) => {
        const isConfirmOpen = openConfirmKey === act.key;
        const button = (
          <Button
            type="text"
            size="small"
            shape="circle"
            loading={act.loading}
            disabled={act.loading}
            aria-label={act.ariaLabel}
            icon={act.icon}
            onClick={act.confirm ? undefined : act.onClick}
            data-testid={act.testId}
            style={{
              border: `1px solid ${token.colorBorderSecondary}`,
              background: token.colorBgContainer,
            }}
          />
        );
        if (!act.confirm) {
          return (
            <Tooltip key={act.key} title={act.title} trigger={["hover", "focus"]}>
              {button}
            </Tooltip>
          );
        }
        return (
          <Popconfirm
            key={act.key}
            placement="bottomRight"
            open={isConfirmOpen}
            onOpenChange={(open) => {
              onConfirmOpenChange(act.key, open);
              if (open) onMouseEnter();
            }}
            title={act.confirm.title}
            description={act.confirm.description}
            okText={act.confirm.okText}
            cancelText={act.confirm.cancelText}
            okButtonProps={{ danger: true, loading: act.loading }}
            getPopupContainer={getHoverCardPopupContainer}
            onConfirm={() => {
              onConfirmOpenChange(act.key, false);
              act.onClick();
            }}
          >
            <Tooltip
              title={act.title}
              trigger={["hover", "focus"]}
              open={isConfirmOpen ? false : undefined}
            >
              {button}
            </Tooltip>
          </Popconfirm>
        );
      })}
    </div>
  );
}

export function ConceptHoverCard(props: ConceptHoverCardProps) {
  const { target, onMouseEnter, onMouseLeave, onClose } = props;
  const { token } = theme.useToken();
  const cardRef = useRef<HTMLElement | null>(null);
  const [rejectConfirmOpen, setRejectConfirmOpen] = useState(false);
  const [toolbarConfirmKey, setToolbarConfirmKey] = useState<string | null>(null);
  const targetSignature = target ? `${target.entityKey}@${target.lineNo}` : null;

  useEffect(() => {
    void targetSignature;
    setRejectConfirmOpen(false);
    setToolbarConfirmKey(null);
  }, [targetSignature]);

  const { certifiedQuery, pendingQuery, certifiedDetail, pendingDetail, isLoading } =
    useHoverCardQueries(target);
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

  const activeToolbarConfirmKey =
    toolbarConfirmKey && headerActions.some((a) => a.key === toolbarConfirmKey && a.confirm)
      ? toolbarConfirmKey
      : null;
  const confirmOpen = rejectConfirmOpen || activeToolbarConfirmKey !== null;

  return createPortal(
    <aside
      ref={cardRef}
      aria-label="概念浮卡"
      data-testid="concept-hover-card"
      data-concept-kind={target.kind}
      data-pinned={target.pinned ? "true" : "false"}
      style={buildHoverCardStyle(pos, token)}
      className="space-y-3 rounded-[14px] p-5"
      onMouseEnter={onMouseEnter}
      onMouseMove={(e) => {
        e.stopPropagation();
        onMouseEnter();
      }}
      onMouseLeave={() => {
        if (!confirmOpen) onMouseLeave();
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onMouseUp={(e) => e.stopPropagation()}
    >
      <HoverCardToolbar
        actions={headerActions}
        openConfirmKey={activeToolbarConfirmKey}
        onConfirmOpenChange={(key, open) => setToolbarConfirmKey(open ? key : null)}
        onMouseEnter={onMouseEnter}
      />

      <HoverCardTitleRow
        kind={target.kind}
        certifiedDetail={certifiedDetail}
        pendingDetail={pendingDetail}
      />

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
