import { ApiClientError, apiClient } from "@/lib/api-client";
import { isProposalQueuedResponse } from "@/lib/api-client-m17";
import { useAuthorDisplay } from "@/lib/author-display";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { relationTypeDisplayName } from "@cheeses/shared";
import type { PendingRelation, PendingRelationReviewItem } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Popconfirm, Tag, Tooltip, Typography, theme } from "antd";
import { ArrowRight } from "lucide-react";
import type { CSSProperties } from "react";
import { DetailSectionLabel } from "./ConceptDetailReadSections";
import { useDetailTileStyle } from "./evidence-line";

type PendingRelationDisplayItem = PendingRelation | PendingRelationReviewItem;

export interface PendingRelationsSectionProps {
  pendingRelations: PendingRelationDisplayItem[];
  onOpenPending: (pendingKey: string) => void;
  onOpenConcept: (conceptId: string) => void;
  testId?: string;
}

function hasReadinessFlags(rel: PendingRelationDisplayItem): rel is PendingRelationReviewItem {
  return "source_ready_to_confirm" in rel && "target_ready_to_confirm" in rel;
}

/**
 * 「待确认候选关系」审核区（M9 概念详情待审区 + v1.4 ADR-087 概念库集中审阅共用）：
 * - 双端均已确认 → 主按钮「确认落盘」；
 * - 含 pending 端点且草稿均满足 VAL-03 → 主按钮「联动确认」（Popconfirm 提示将顺带落盘的概念）；
 * - 含未补全草稿的 pending 端点 → 置灰提示并引导点击端点芯片直达补全；
 * - 无候选时整块不渲染（零空壳占位）。
 */
export function PendingRelationsSection({
  pendingRelations,
  onOpenPending,
  onOpenConcept,
  testId = "pending-relations-section",
}: PendingRelationsSectionProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  // v2.0 M18（R18 / 剧本 21 ②）：候选关系归属作者消歧（`PendingRelation.owner_user_id`，
  // 按 evidence 首个有归属文档推导）；组织数据缺失时退化不渲染，绝不伪造部门角色。
  const { displayAuthor } = useAuthorDisplay();
  const tileStyle = useDetailTileStyle();
  const mutedStyle = { color: token.colorTextTertiary };
  const linkStyle = { color: token.colorText } as CSSProperties;

  const confirmMutation = useMutation({
    mutationFn: ({ pendingRelId, cascade }: { pendingRelId: string; cascade: boolean }) =>
      apiClient.confirmPendingRelation(
        pendingRelId,
        cascade ? { cascade_confirm_endpoints: true } : {},
      ),
    onSuccess: async (res) => {
      if (isProposalQueuedResponse(res)) {
        toast.info("已提交确认候选关系申请，等待域维护者审批");
      } else {
        const cascadedCount = res.confirmed_concepts?.length ?? 0;
        toast.success(
          cascadedCount > 0 ? `已顺带确认 ${cascadedCount} 个概念并落盘关系` : "候选关系已确认落盘",
        );
      }
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "确认失败，请重试。");
    },
  });

  const rejectMutation = useMutation({
    mutationFn: (pendingRelId: string) => apiClient.rejectPendingRelation(pendingRelId),
    onSuccess: async (res) => {
      if (isProposalQueuedResponse(res)) {
        toast.info("已提交忽略候选关系申请，等待域维护者审批");
      } else {
        toast.success("已忽略该候选关系");
      }
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "忽略失败，请重试。");
    },
  });

  if (pendingRelations.length === 0) return null;

  const renderEndpoint = (rel: PendingRelationDisplayItem, side: "source" | "target") => {
    const kind = side === "source" ? rel.source_ref_kind : rel.target_ref_kind;
    const ref = side === "source" ? rel.source_ref : rel.target_ref;
    const name = side === "source" ? rel.source_name : rel.target_name;
    if (kind === "pending") {
      return (
        <button
          type="button"
          onClick={() => onOpenPending(ref)}
          className="inline-flex cursor-pointer items-center gap-1 rounded-full border-0 px-2 py-0.5 font-medium"
          style={{
            background: token.colorFillQuaternary,
            color: token.colorText,
          }}
          data-testid="pending-relation-endpoint-pending"
        >
          <span
            aria-hidden="true"
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ background: token.colorWarning }}
          />
          {name}
        </button>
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

  const renderConfirmAction = (rel: PendingRelationDisplayItem) => {
    const isConfirming =
      confirmMutation.isPending && confirmMutation.variables?.pendingRelId === rel.pending_rel_id;
    const pendingNames: string[] = [];
    if (rel.source_ref_kind === "pending") pendingNames.push(rel.source_name);
    if (rel.target_ref_kind === "pending" && rel.target_ref !== rel.source_ref) {
      pendingNames.push(rel.target_name);
    }

    if (pendingNames.length === 0 || !hasReadinessFlags(rel)) {
      return (
        <Button
          type="primary"
          size="small"
          loading={isConfirming}
          onClick={() =>
            confirmMutation.mutate({ pendingRelId: rel.pending_rel_id, cascade: false })
          }
          data-testid="btn-confirm-pending-relation"
        >
          确认落盘
        </Button>
      );
    }

    const bothReady = rel.source_ready_to_confirm && rel.target_ready_to_confirm;
    if (bothReady) {
      return (
        <Popconfirm
          title={`将顺带确认概念「${pendingNames.join("」「")}」并建立关系？`}
          description="确认后将依次落盘待确认概念页与显式关系。"
          okText="关联"
          cancelText="取消"
          onConfirm={() =>
            confirmMutation.mutate({ pendingRelId: rel.pending_rel_id, cascade: true })
          }
        >
          <Button
            type="primary"
            size="small"
            loading={isConfirming}
            data-testid="btn-cascade-confirm-pending-relation"
          >
            关联
          </Button>
        </Popconfirm>
      );
    }

    return (
      <Tooltip title="存在尚未补全简介或要点的待确认端点，请先点击端点词补齐草稿">
        <Button size="small" disabled data-testid="btn-pending-relation-incomplete">
          需先补全端点
        </Button>
      </Tooltip>
    );
  };

  return (
    <section className="space-y-2" data-testid={testId}>
      <DetailSectionLabel label="待确认候选关系" meta={String(pendingRelations.length)} />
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
                <Tag style={{ marginInlineEnd: 0 }}>
                  {relationTypeDisplayName(rel.relation_type)}
                </Tag>
                <ArrowRight style={mutedStyle} aria-hidden="true" />
                {renderEndpoint(rel, "target")}
              </div>
              <p className="m-0" style={{ color: token.colorTextSecondary }}>
                依据：{rel.rationale}
              </p>
              {(() => {
                const sourceAuthor = displayAuthor(rel.source_author_user_id);
                const targetAuthor = displayAuthor(rel.target_author_user_id);
                const isCrossAuthor = Boolean(
                  rel.source_author_user_id &&
                    rel.target_author_user_id &&
                    rel.source_author_user_id !== rel.target_author_user_id,
                );
                if (sourceAuthor || targetAuthor) {
                  return (
                    <div
                      className="flex flex-wrap items-center gap-1.5"
                      data-testid="pending-relation-provenance"
                    >
                      {isCrossAuthor ? (
                        <Tag style={{ marginInlineEnd: 0 }} data-testid="pending-relation-cross">
                          跨人关联
                        </Tag>
                      ) : null}
                      <Typography.Text type="secondary" data-testid="pending-relation-owner">
                        双端出处：{rel.source_name}（{sourceAuthor ?? "未归属"}） →{" "}
                        {rel.target_name}（{targetAuthor ?? "未归属"}）
                      </Typography.Text>
                    </div>
                  );
                }
                const ownerLabel = displayAuthor(rel.owner_user_id);
                return ownerLabel ? (
                  <Typography.Text
                    type="secondary"
                    className="block"
                    data-testid="pending-relation-owner"
                  >
                    归属作者：{ownerLabel}
                  </Typography.Text>
                ) : null;
              })()}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {renderConfirmAction(rel)}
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
    </section>
  );
}

/**
 * 概念库「待确认」页签内嵌的集中待确认关系审阅区（v1.4 ADR-087）：
 * 按需拉取 `GET /api/relations/pending`，0 条时整块隐藏不占空壳。
 */
export function CentralPendingRelationsPanel(props: {
  readonly enabled: boolean;
  readonly onOpenPending: (pendingKey: string) => void;
  readonly onOpenConcept: (conceptId: string) => void;
}) {
  const query = useQuery({
    queryKey: queryKeys.pendingRelations,
    queryFn: apiClient.listPendingRelations,
    enabled: props.enabled,
  });
  if (!props.enabled || !query.data || query.data.items.length === 0) {
    return null;
  }
  return (
    <PendingRelationsSection
      pendingRelations={query.data.items}
      onOpenPending={props.onOpenPending}
      onOpenConcept={props.onOpenConcept}
      testId="central-pending-relations-section"
    />
  );
}
