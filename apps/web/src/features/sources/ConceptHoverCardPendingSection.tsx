import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type { PendingConceptDetailResponse } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Popconfirm, theme } from "antd";
import { useEffect, useRef, useState } from "react";

export interface ConceptHoverCardPendingSectionProps {
  readonly detail: PendingConceptDetailResponse;
  readonly targetLineNo: number;
  readonly onMouseEnter: () => void;
  readonly onClose: () => void;
  readonly onOpenPendingDrawer: (pendingKey: string, name: string, lineNo: number) => void;
  readonly onRejectConfirmOpenChange: (open: boolean) => void;
}

/**
 * 待确认概念浮卡展示区（v3.13 W3 拆自 `ConceptHoverCard.tsx`）：
 * 展示预填简介（空时依次回落首条要点 / 摘录），提供「确认并落盘 / 补全并确认」与「忽略」Popconfirm。
 */
export function ConceptHoverCardPendingSection({
  detail,
  targetLineNo,
  onMouseEnter,
  onClose,
  onOpenPendingDrawer,
  onRejectConfirmOpenChange,
}: ConceptHoverCardPendingSectionProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const [rejectConfirmOpen, setRejectConfirmOpen] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      onRejectConfirmOpenChange(false);
    };
  }, [onRejectConfirmOpenChange]);

  const confirmPendingMutation = useMutation({
    mutationFn: () =>
      apiClient.confirmConcept({
        pending_key: detail.pending_key,
        name: detail.name,
        summary: (detail.draft_summary ?? "").trim(),
        key_points: (detail.draft_key_points ?? []).map((p) => p.trim()).filter(Boolean),
        aliases: detail.suggested_aliases ?? [],
        tags: [],
        properties: detail.draft_properties ?? {},
      }),
    onSuccess: async () => {
      if (mountedRef.current) {
        onClose();
      }
      toast.success("概念已确认并落盘");
      queryClient.removeQueries({ queryKey: queryKeys.pendingConceptDetail(detail.pending_key) });
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "确认落盘失败，请重试。");
    },
  });

  const rejectPendingMutation = useMutation({
    mutationFn: (pendingKey: string) => apiClient.rejectConcept({ pending_key: pendingKey }),
    onSuccess: async (_data, rejectedKey) => {
      if (mountedRef.current) {
        onClose();
      }
      toast.info("已忽略该待确认概念");
      queryClient.removeQueries({ queryKey: queryKeys.pendingConceptDetail(rejectedKey) });
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "忽略失败，请重试。");
    },
  });

  const busy = confirmPendingMutation.isPending || rejectPendingMutation.isPending;

  return (
    <>
      {detail.draft_summary ? (
        <p className="m-0 line-clamp-3" style={{ color: token.colorTextSecondary }}>
          {detail.draft_summary}
        </p>
      ) : detail.draft_key_points && detail.draft_key_points.length > 0 ? (
        <p className="m-0 line-clamp-3" style={{ color: token.colorTextSecondary }}>
          {detail.draft_key_points[0]}
        </p>
      ) : detail.evidence[0] ? (
        <p className="m-0 line-clamp-3" style={{ color: token.colorTextTertiary }}>
          摘录：{detail.evidence[0].excerpt}
        </p>
      ) : null}

      <div
        className="flex items-center justify-between gap-2 pt-2"
        style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
      >
        {detail.ready_to_confirm ? (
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
              onOpenPendingDrawer(detail.pending_key, detail.name, targetLineNo);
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
            onRejectConfirmOpenChange(open);
            if (open) onMouseEnter();
          }}
          title="确认永久忽略该待确认概念？"
          description="忽略后写入永久驳回记录，以后不会再出现。"
          okText="永久忽略"
          cancelText="取消"
          okButtonProps={{ danger: true, loading: rejectPendingMutation.isPending }}
          onConfirm={() => {
            setRejectConfirmOpen(false);
            onRejectConfirmOpenChange(false);
            rejectPendingMutation.mutate(detail.pending_key);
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
  );
}
