import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { ArrowRightOutlined } from "@ant-design/icons";
import { relationTypeDisplayName } from "@cheeses/shared";
import type { PendingRelation } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Popconfirm, Tag, theme } from "antd";
import type { CSSProperties } from "react";
import { useDetailTileStyle } from "./evidence-line";

export interface PendingRelationsSectionProps {
  pendingRelations: PendingRelation[];
  onOpenPending: (pendingKey: string) => void;
  onOpenConcept: (conceptId: string) => void;
}

/**
 * 已确认概念页的「待确认候选关系」审核区（M9 契约 07 §2.2，图谱主画布 0 渲染）：
 * 每条候选展示双端（待确认端可跳候选详情）+ 依据，确认后经唯一写通道落盘正式关系；
 * 无候选时整块不渲染（避免空壳占位）。
 */
export function PendingRelationsSection({
  pendingRelations,
  onOpenPending,
  onOpenConcept,
}: PendingRelationsSectionProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const tileStyle = useDetailTileStyle();
  const mutedStyle = { color: token.colorTextTertiary };
  const linkStyle = { color: token.colorText } as CSSProperties;

  const confirmMutation = useMutation({
    mutationFn: (pendingRelId: string) => apiClient.confirmPendingRelation(pendingRelId, {}),
    onSuccess: async () => {
      toast.success("候选关系已确认落盘");
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      // 422：候选端点尚未确认落盘时服务端返回的用户文案，原样展示
      toast.error(err instanceof ApiClientError ? err.message : "确认失败，请重试。");
    },
  });

  const rejectMutation = useMutation({
    mutationFn: (pendingRelId: string) => apiClient.rejectPendingRelation(pendingRelId),
    onSuccess: async () => {
      toast.success("已忽略该候选关系");
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "忽略失败，请重试。");
    },
  });

  if (pendingRelations.length === 0) return null;

  const renderEndpoint = (rel: PendingRelation, side: "source" | "target") => {
    const kind = side === "source" ? rel.source_ref_kind : rel.target_ref_kind;
    const ref = side === "source" ? rel.source_ref : rel.target_ref;
    const name = side === "source" ? rel.source_name : rel.target_name;
    if (kind === "pending") {
      return (
        <Tag
          color="warning"
          style={{ marginInlineEnd: 0, cursor: "pointer" }}
          onClick={() => onOpenPending(ref)}
          data-testid="pending-relation-endpoint-pending"
        >
          待确认：{name}
        </Tag>
      );
    }
    return (
      <Button
        type="link"
        size="small"
        className="px-0! font-medium"
        style={linkStyle}
        onClick={() => onOpenConcept(ref)}
        data-testid="pending-relation-endpoint-concept"
      >
        {name}
      </Button>
    );
  };

  return (
    <div data-testid="pending-relations-section">
      <Card size="small" title="待确认候选关系">
        <div className="space-y-2">
          {pendingRelations.map((rel) => (
            <div
              key={rel.pending_rel_id}
              className="flex items-start justify-between gap-3 px-3 py-2.5"
              style={tileStyle}
              data-testid="pending-relation-item"
              data-pending-rel-id={rel.pending_rel_id}
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  {renderEndpoint(rel, "source")}
                  <Tag color="processing" style={{ marginInlineEnd: 0 }}>
                    {relationTypeDisplayName(rel.relation_type)}
                  </Tag>
                  <ArrowRightOutlined style={mutedStyle} aria-hidden="true" />
                  {renderEndpoint(rel, "target")}
                </div>
                <p className="m-0" style={{ color: token.colorTextSecondary }}>
                  依据：{rel.rationale}
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  type="primary"
                  size="small"
                  loading={
                    confirmMutation.isPending && confirmMutation.variables === rel.pending_rel_id
                  }
                  onClick={() => confirmMutation.mutate(rel.pending_rel_id)}
                  data-testid="btn-confirm-pending-relation"
                >
                  确认落盘
                </Button>
                <Popconfirm
                  title="确认永久忽略该候选关系？以后不会再出现。"
                  okText="永久忽略"
                  okButtonProps={{ danger: true }}
                  cancelText="取消"
                  onConfirm={() => rejectMutation.mutate(rel.pending_rel_id)}
                >
                  <Button
                    size="small"
                    loading={
                      rejectMutation.isPending && rejectMutation.variables === rel.pending_rel_id
                    }
                    data-testid="btn-reject-pending-relation"
                  >
                    忽略
                  </Button>
                </Popconfirm>
              </div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
