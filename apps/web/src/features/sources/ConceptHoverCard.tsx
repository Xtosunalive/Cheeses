import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { useQuery } from "@tanstack/react-query";
import { Button, Spin, Tooltip, Typography, theme } from "antd";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ConceptHoverCardCertifiedSection } from "./ConceptHoverCardCertifiedSection";
import { ConceptHoverCardPendingSection } from "./ConceptHoverCardPendingSection";
import type { ExistingConceptOption } from "./SelectionToolbar";
import { buildHoverCardHeaderActions, useHoverCardPosition } from "./concept-hover-card-helpers";
import type { ConceptHoverTarget } from "./useConceptHoverCard";

/**
 * 悬停/点击概念浮卡（v3.13 W3 拆分超线函数并收敛精简视觉）：
 * - 定位：`useLayoutEffect` 优先锚点上方，空间不足自动翻转下方，左右视口夹紧，`createPortal` 防裁切；
 * - 顶部动作：右上角圆形纯图标按钮（编辑 / 详情 / 图谱 / 关闭，均带 `aria-label` + `Tooltip`）；
 * - 已确认态：简短定义、1 跳关系中性胶囊、当前行出处核对；
 * - 待确认态：由 `ConceptHoverCardPendingSection` 承载预填简介、确认/补全与忽略 Popconfirm。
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

  const contentVersion =
    target?.kind === "certified"
      ? `${certifiedQuery.dataUpdatedAt}:${certifiedQuery.isLoading}`
      : `${pendingQuery.dataUpdatedAt}:${pendingQuery.isLoading}`;
  const pos = useHoverCardPosition(target, contentVersion, cardRef);

  if (!target || typeof document === "undefined") return null;

  const isLoading = target.kind === "certified" ? certifiedQuery.isLoading : pendingQuery.isLoading;
  const certifiedDetail = target.kind === "certified" ? certifiedQuery.data : undefined;
  const pendingDetail = target.kind === "pending" ? pendingQuery.data : undefined;
  const headerActions = buildHoverCardHeaderActions({
    target,
    certifiedDetail,
    pendingDetail,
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
        width: 320,
        maxHeight: "calc(100vh - 24px)",
        overflowY: "auto",
        maxWidth: "calc(100vw - 24px)",
        zIndex: 1060,
        background: token.colorBgElevated,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG,
        boxShadow: token.boxShadowSecondary,
        color: token.colorText,
      }}
      className="space-y-2.5 p-3"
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
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            {target.kind === "pending" ? (
              <span
                aria-hidden="true"
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ background: token.colorWarning }}
              />
            ) : null}
            <Typography.Text strong ellipsis className="block">
              {certifiedDetail?.concept.name ?? pendingDetail?.name ?? "加载中..."}
            </Typography.Text>
          </div>
          {certifiedDetail && certifiedDetail.concept.aliases.length > 0 ? (
            <Typography.Text type="secondary" ellipsis className="block">
              别名：{certifiedDetail.concept.aliases.join("、")}
            </Typography.Text>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {headerActions.map((act) => (
            <Tooltip key={act.key} title={act.title} trigger={["hover", "focus"]}>
              <Button
                type="text"
                size="small"
                shape="circle"
                aria-label={act.ariaLabel}
                icon={act.icon}
                onClick={act.onClick}
                data-testid={act.testId}
              />
            </Tooltip>
          ))}
        </div>
      </div>
      {isLoading ? (
        <div className="flex justify-center py-4">
          <Spin size="small" />
        </div>
      ) : certifiedDetail ? (
        <ConceptHoverCardCertifiedSection
          detail={certifiedDetail}
          targetLineNo={target.lineNo}
          documentId={props.documentId}
          documentHash={props.documentHash}
          line={props.line}
          concepts={props.concepts}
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
