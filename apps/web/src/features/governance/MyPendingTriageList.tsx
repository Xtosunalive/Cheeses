import { ApiClientError, apiClient } from "@/lib/api-client";
import { formatLocalDateTime } from "@/lib/format-time";
import { toast } from "@/lib/toast";
import type { ChangeProposal } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Empty, Tooltip, Typography, theme } from "antd";
import { Eye, Undo2 } from "lucide-react";
import {
  PROPOSAL_STATUS_META,
  formatActionLabel,
  formatFieldLabel,
  formatRiskTierLabel,
  getProposalStatusDotTone,
  getProposalTargetTitle,
} from "./governanceLabels";

export interface MyPendingTriageListProps {
  items: ChangeProposal[];
  conceptNameById?: ReadonlyMap<string, string>;
  onSelectProposal: (proposal: ChangeProposal) => void;
}

/**
 * 「我的申请」列表：展示本人提交的申请单、风险门分级与当前状态，支持查看详情与撤回。
 */
export function MyPendingTriageList({
  items,
  conceptNameById,
  onSelectProposal,
}: MyPendingTriageListProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const dotColors = {
    warning: token.colorWarning,
    success: token.colorSuccess,
    error: token.colorError,
    neutral: token.colorTextTertiary,
  } as const;

  const withdrawMutation = useMutation({
    mutationFn: (id: string) => apiClient.withdrawGovernanceProposal(id),
    onSuccess: async () => {
      toast.success("已撤回申请");
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "撤回申请失败，请重试。");
    },
  });

  if (items.length === 0) {
    return (
      <div className="py-10" data-testid="my-proposals-empty">
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无申请记录" />
      </div>
    );
  }

  return (
    <div className="space-y-2" data-testid="my-proposals-list">
      {items.map((proposal) => {
        const meta = PROPOSAL_STATUS_META[proposal.status];
        const dotColor = dotColors[getProposalStatusDotTone(proposal.status)];
        return (
          <div
            key={proposal.proposal_id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] px-4 py-2.5"
            style={{
              background: token.colorBgContainer,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
            data-testid={`my-proposal-item-${proposal.proposal_id}`}
          >
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Typography.Text strong>
                  {getProposalTargetTitle(proposal, conceptNameById)}
                </Typography.Text>
                <span
                  className="micro rounded px-1.5 py-0.5"
                  style={{
                    background: token.colorFillQuaternary,
                    color: token.colorTextSecondary,
                    border: `1px solid ${token.colorBorderSecondary}`,
                  }}
                  data-testid={`proposal-risk-tier-${proposal.proposal_id}`}
                >
                  {formatRiskTierLabel(proposal.risk_tier)}
                </span>
                <Typography.Text className="micro" style={{ color: token.colorTextTertiary }}>
                  {formatActionLabel(proposal.action_id)}
                </Typography.Text>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span
                  className="micro inline-flex items-center gap-1.5"
                  style={{ color: token.colorTextSecondary }}
                >
                  <span
                    aria-hidden="true"
                    className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ background: dotColor }}
                  />
                  <span>{meta.label}</span>
                </span>
                <Typography.Text
                  className="micro tabular-nums"
                  style={{ color: token.colorTextTertiary }}
                >
                  提交于 {formatLocalDateTime(proposal.created_at)}
                </Typography.Text>
                {proposal.conflict_fields.map((field) => (
                  <span
                    key={field}
                    className="micro rounded px-1.5 py-0.5"
                    style={{
                      background: token.colorFillQuaternary,
                      color: token.colorTextSecondary,
                      border: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    冲突：{formatFieldLabel(field)}
                  </span>
                ))}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <Tooltip title="查看" trigger={["hover", "focus"]}>
                <Button
                  size="small"
                  icon={<Eye aria-hidden="true" />}
                  aria-label="查看"
                  onClick={() => onSelectProposal(proposal)}
                  data-testid={`btn-view-my-proposal-${proposal.proposal_id}`}
                />
              </Tooltip>
              {proposal.status === "pending" ? (
                <Tooltip title="撤回" trigger={["hover", "focus"]}>
                  <Button
                    size="small"
                    danger
                    icon={<Undo2 aria-hidden="true" />}
                    aria-label="撤回"
                    loading={
                      withdrawMutation.isPending &&
                      withdrawMutation.variables === proposal.proposal_id
                    }
                    onClick={() => withdrawMutation.mutate(proposal.proposal_id)}
                    data-testid={`btn-withdraw-${proposal.proposal_id}`}
                  />
                </Tooltip>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
