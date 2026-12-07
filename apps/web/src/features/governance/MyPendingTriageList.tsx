import { ApiClientError, apiClient } from "@/lib/api-client";
import { formatLocalDateTime } from "@/lib/format-time";
import { toast } from "@/lib/toast";
import type { ChangeProposal } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Empty, Space, Tag, Tooltip, Typography, theme } from "antd";
import { Eye, Undo2 } from "lucide-react";
import {
  PROPOSAL_STATUS_META,
  formatActionLabel,
  formatFieldLabel,
  getProposalTargetTitle,
} from "./governanceLabels";

export interface MyPendingTriageListProps {
  items: ChangeProposal[];
  conceptNameById?: ReadonlyMap<string, string>;
  onSelectProposal: (proposal: ChangeProposal) => void;
}

/**
 * 「我的申请」列表（v2.0 M17）：展示本人提交的申请单与当前状态，支持撤回待审批申请。
 */
export function MyPendingTriageList({
  items,
  conceptNameById,
  onSelectProposal,
}: MyPendingTriageListProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();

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
        <Empty description="暂无申请记录" />
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid="my-proposals-list">
      {items.map((proposal) => {
        const meta = PROPOSAL_STATUS_META[proposal.status];
        return (
          <div
            key={proposal.proposal_id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg px-4 py-3"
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
                <Tag color={meta.color}>{meta.label}</Tag>
                <Typography.Text type="secondary">
                  {formatActionLabel(proposal.action_id)}
                </Typography.Text>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Typography.Text type="secondary">
                  提交于 {formatLocalDateTime(proposal.created_at)}
                </Typography.Text>
                {proposal.conflict_fields.length > 0 ? (
                  <Space size={[4, 4]} wrap>
                    {proposal.conflict_fields.map((field) => (
                      <Tag key={field} color="warning">
                        冲突：{formatFieldLabel(field)}
                      </Tag>
                    ))}
                  </Space>
                ) : null}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <Tooltip title="查看">
                <Button
                  size="small"
                  icon={<Eye />}
                  aria-label="查看"
                  onClick={() => onSelectProposal(proposal)}
                  data-testid={`btn-view-my-proposal-${proposal.proposal_id}`}
                />
              </Tooltip>
              {proposal.status === "pending" ? (
                <Tooltip title="撤回">
                  <Button
                    size="small"
                    danger
                    icon={<Undo2 />}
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
