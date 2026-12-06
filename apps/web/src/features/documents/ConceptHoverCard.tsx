import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Popconfirm, Spin, Tag, Typography, theme } from "antd";
import { X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ConceptHoverTarget } from "./useConceptHoverCard";

/**
 * 悬停/点击概念浮卡（1:1 移植 MoonBeam NoteHoverCard.tsx 定位与事件隔离逻辑，严守 AntD Token）：
 * - 定位：`useLayoutEffect` 优先锚点上方，空间不足自动翻转下方，左右视口夹紧，`createPortal` 防裁切；
 * - 已确认态：展示名称、别名、简介、前 2 条核心要点、1 跳关系 Tag，支持「编辑」「图谱」「移除此行出处」；
 * - 待确认态：展示琥珀点、名称、预填简介与要点（空时回落摘录），满足 VAL-03 显示 1 击「确认并落盘」，
 *   未满足显示「补全并确认」，次按钮均为「忽略」（Popconfirm 永久驳回）。
 */

export interface ConceptHoverCardProps {
  readonly target: ConceptHoverTarget | null;
  readonly documentId: string;
  readonly onMouseEnter: () => void;
  readonly onMouseLeave: () => void;
  readonly onClose: () => void;
  readonly onOpenCertifiedDrawer: (conceptId: string, name: string, lineNo: number) => void;
  readonly onOpenPendingDrawer: (pendingKey: string, name: string, lineNo: number) => void;
  readonly onOpenInGraph: (conceptId: string) => void;
}

export function ConceptHoverCard({
  target,
  documentId,
  onMouseEnter,
  onMouseLeave,
  onClose,
  onOpenCertifiedDrawer,
  onOpenPendingDrawer,
  onOpenInGraph,
}: ConceptHoverCardProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const cardRef = useRef<HTMLElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: target?.rect.left ?? 12,
    top: (target?.rect.bottom ?? 12) + 8,
  });
  const [rejectConfirmOpen, setRejectConfirmOpen] = useState(false);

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

  const confirmPendingMutation = useMutation({
    mutationFn: () => {
      const detail = pendingQuery.data;
      if (!detail) throw new Error("草稿未就绪");
      return apiClient.confirmConcept({
        pending_key: detail.pending_key,
        name: detail.name,
        summary: (detail.draft_summary ?? "").trim(),
        key_points: (detail.draft_key_points ?? []).map((p) => p.trim()).filter(Boolean),
        aliases: detail.suggested_aliases ?? [],
        tags: [],
        properties: detail.draft_properties ?? {},
      });
    },
    onSuccess: async () => {
      const key = pendingQuery.data?.pending_key;
      onClose();
      toast.success("概念已确认并落盘");
      if (key) {
        queryClient.removeQueries({ queryKey: queryKeys.pendingConceptDetail(key) });
      }
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "确认落盘失败，请重试。");
    },
  });

  const rejectPendingMutation = useMutation({
    mutationFn: (pendingKey: string) => apiClient.rejectConcept({ pending_key: pendingKey }),
    onSuccess: async (_data, rejectedKey) => {
      onClose();
      toast.info("已忽略该待确认概念");
      queryClient.removeQueries({ queryKey: queryKeys.pendingConceptDetail(rejectedKey) });
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "忽略失败，请重试。");
    },
  });

  const removeEvidenceMutation = useMutation({
    mutationFn: () => {
      const detail = certifiedQuery.data;
      if (!detail || !target) throw new Error("概念详情未就绪");
      const locator = `L${target.lineNo}`;
      const matched = detail.evidence.find(
        (ev) => ev.document_id === documentId && ev.locator === locator,
      );
      if (!matched) throw new Error("此行未绑定显式出处，无需移除");
      return apiClient.updateConcept(detail.concept.id, {
        name: detail.concept.name,
        aliases: detail.concept.aliases,
        summary: detail.concept.summary,
        key_points: detail.concept.key_points,
        tags: detail.concept.tags,
        properties: detail.concept.properties,
        remove_evidence: [
          {
            document_id: matched.document_id,
            locator: matched.locator,
            excerpt: matched.excerpt,
          },
        ],
        expected_file_sha256: detail.file_sha256,
      });
    },
    onSuccess: async () => {
      onClose();
      toast.success("已移除此行出处绑定");
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "移除出处失败，请刷新后重试。");
    },
  });

  const contentVersion =
    target?.kind === "certified"
      ? `${certifiedQuery.dataUpdatedAt}:${certifiedQuery.isLoading}`
      : `${pendingQuery.dataUpdatedAt}:${pendingQuery.isLoading}`;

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
  }, [target, contentVersion]);

  if (!target || typeof document === "undefined") {
    return null;
  }

  const isLoading = target.kind === "certified" ? certifiedQuery.isLoading : pendingQuery.isLoading;
  const certifiedDetail = target.kind === "certified" ? certifiedQuery.data : undefined;
  const pendingDetail = target.kind === "pending" ? pendingQuery.data : undefined;
  const matchingCertifiedEvidence = certifiedDetail?.evidence.find(
    (ev) => ev.document_id === documentId && ev.locator === `L${target.lineNo}`,
  );
  const busy =
    confirmPendingMutation.isPending ||
    rejectPendingMutation.isPending ||
    removeEvidenceMutation.isPending;

  const cardNode = (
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
        if (!rejectConfirmOpen) {
          onMouseLeave();
        }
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
        <Button
          type="text"
          size="small"
          aria-label="关闭浮卡"
          icon={<X />}
          onClick={onClose}
          data-testid="hover-card-close-btn"
        />
      </div>

      {isLoading ? (
        <div className="flex justify-center py-4">
          <Spin size="small" />
        </div>
      ) : certifiedDetail ? (
        <>
          <p className="m-0 line-clamp-3" style={{ color: token.colorTextSecondary }}>
            {certifiedDetail.concept.summary}
          </p>
          {certifiedDetail.concept.key_points.length > 0 ? (
            <ul className="m-0 list-disc space-y-1 pl-4" style={{ color: token.colorText }}>
              {certifiedDetail.concept.key_points.slice(0, 2).map((point) => (
                <li key={point} className="line-clamp-2">
                  {point}
                </li>
              ))}
            </ul>
          ) : null}
          {certifiedDetail.relations.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {certifiedDetail.relations.slice(0, 4).map((rel) => (
                <Tag key={rel.id} style={{ marginInlineEnd: 0 }}>
                  {rel.relation_display_name} · {rel.peer_name}
                </Tag>
              ))}
            </div>
          ) : null}
          <div
            className="flex flex-wrap items-center justify-between gap-1.5 pt-2"
            style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
          >
            <div className="flex items-center gap-1">
              <Button
                size="small"
                type="primary"
                onClick={() => {
                  onClose();
                  onOpenCertifiedDrawer(
                    certifiedDetail.concept.id,
                    certifiedDetail.concept.name,
                    target.lineNo,
                  );
                }}
                data-testid="hover-card-edit-btn"
              >
                编辑
              </Button>
              <Button
                size="small"
                onClick={() => {
                  onClose();
                  onOpenInGraph(certifiedDetail.concept.id);
                }}
                data-testid="hover-card-graph-btn"
              >
                图谱
              </Button>
            </div>
            {matchingCertifiedEvidence ? (
              <Button
                size="small"
                type="text"
                danger
                loading={removeEvidenceMutation.isPending}
                disabled={busy}
                onClick={() => removeEvidenceMutation.mutate()}
                data-testid="hover-card-remove-evidence-btn"
              >
                移除此行出处
              </Button>
            ) : null}
          </div>
        </>
      ) : pendingDetail ? (
        <>
          {pendingDetail.draft_summary ? (
            <p className="m-0 line-clamp-3" style={{ color: token.colorTextSecondary }}>
              {pendingDetail.draft_summary}
            </p>
          ) : null}
          {pendingDetail.draft_key_points && pendingDetail.draft_key_points.length > 0 ? (
            <ul className="m-0 list-disc space-y-1 pl-4" style={{ color: token.colorText }}>
              {pendingDetail.draft_key_points.slice(0, 3).map((point) => (
                <li key={point} className="line-clamp-2">
                  {point}
                </li>
              ))}
            </ul>
          ) : !pendingDetail.draft_summary && pendingDetail.evidence[0] ? (
            <p className="m-0 line-clamp-3" style={{ color: token.colorTextTertiary }}>
              摘录：{pendingDetail.evidence[0].excerpt}
            </p>
          ) : null}
          <div
            className="flex items-center justify-between gap-2 pt-2"
            style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
          >
            {pendingDetail.ready_to_confirm ? (
              <Button
                size="small"
                type="primary"
                loading={confirmPendingMutation.isPending}
                disabled={busy}
                onClick={() => confirmPendingMutation.mutate()}
                data-testid="hover-card-confirm-btn"
              >
                确认并落盘
              </Button>
            ) : (
              <Button
                size="small"
                type="primary"
                disabled={busy}
                onClick={() => {
                  onClose();
                  onOpenPendingDrawer(pendingDetail.pending_key, pendingDetail.name, target.lineNo);
                }}
                data-testid="hover-card-complete-btn"
              >
                补全并确认
              </Button>
            )}
            <Popconfirm
              open={rejectConfirmOpen}
              onOpenChange={(open) => {
                setRejectConfirmOpen(open);
                if (open) onMouseEnter();
              }}
              title="确认永久忽略该待确认概念？"
              description="忽略后写入永久驳回记录，以后不会再出现。"
              okText="永久忽略"
              cancelText="取消"
              okButtonProps={{ danger: true, loading: rejectPendingMutation.isPending }}
              onConfirm={() => {
                setRejectConfirmOpen(false);
                rejectPendingMutation.mutate(pendingDetail.pending_key);
              }}
            >
              <Button
                size="small"
                disabled={busy}
                loading={rejectPendingMutation.isPending}
                data-testid="hover-card-reject-btn"
              >
                忽略
              </Button>
            </Popconfirm>
          </div>
        </>
      ) : (
        <Typography.Text type="secondary">未找到对应概念详情，可能已被处理。</Typography.Text>
      )}
    </aside>
  );

  return createPortal(cardNode, document.body);
}
