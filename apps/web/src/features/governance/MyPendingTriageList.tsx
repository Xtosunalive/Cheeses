import { ApiClientError, apiClient } from "@/lib/api-client";
import { toast } from "@/lib/toast";
import type { ChangeProposal } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Empty, Space, Tag, Typography, theme } from "antd";
import { Eye, Undo2 } from "lucide-react";
import {
  PROPOSAL_STATUS_META,
  formatActionLabel,
  formatFieldLabel,
  getProposalTargetTitle,
} from "./governanceLabels";

export interface MyPendingTriageListProps {
  items: ChangeProposal[];
  onSelectProposal: (proposal: ChangeProposal) => void;
}

/**
 * 「我的提案」列表（v2.0 M17）：展示本人提交的变更提案与当前状态，支持撤回待审阅提案。
 */
export function MyPendingTriageList({ items, onSelectProposal }: MyPendingTriageListProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();

  const withdrawMutation = useMutation({
    mutationFn: (id: string) => apiClient.withdrawGovernanceProposal(id),
    onSuccess: async () => {
      toast.success("已撤回提案");
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "撤回提案失败，请重试。");
    },
  });

  if (items.length === 0) {
    return (
      <div className="py-10" data-testid="my-proposals-empty">
        <Empty description="暂无我提交的变更提案" />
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
                <Typography.Text strong>{getProposalTargetTitle(proposal)}</Typography.Text>
                <Tag color={meta.color}>{meta.label}</Tag>
                <Typography.Text type="secondary">
                  {formatActionLabel(proposal.action_id)}
                </Typography.Text>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Typography.Text type="secondary">提交于 {proposal.created_at}</Typography.Text>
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
              <Button
                size="small"
                icon={<Eye />}
                onClick={() => onSelectProposal(proposal)}
                data-testid={`btn-view-my-proposal-${proposal.proposal_id}`}
              >
                查看
              </Button>
              {proposal.status === "pending" ? (
                <Button
                  size="small"
                  danger
                  icon={<Undo2 />}
                  loading={
                    withdrawMutation.isPending &&
                    withdrawMutation.variables === proposal.proposal_id
                  }
                  onClick={() => withdrawMutation.mutate(proposal.proposal_id)}
                  data-testid={`btn-withdraw-${proposal.proposal_id}`}
                >
                  撤回
                </Button>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
