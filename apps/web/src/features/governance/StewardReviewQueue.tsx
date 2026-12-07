import { formatLocalDateTime } from "@/lib/format-time";
import type { ChangeProposal } from "@cheeses/shared";
import { Button, Empty, Space, Tag, Typography, theme } from "antd";
import { ClipboardCheck } from "lucide-react";
import {
  PROPOSAL_STATUS_META,
  formatActionLabel,
  formatFieldLabel,
  getProposalTargetTitle,
} from "./governanceLabels";

export interface StewardReviewQueueProps {
  items: ChangeProposal[];
  conceptNameById?: ReadonlyMap<string, string>;
  onReviewProposal: (proposal: ChangeProposal) => void;
}

/**
 * 「待我审批（Steward 队列）」列表（v2.0 M17）：
 * 展示指派给当前域维护者 / Owner 审批的申请单。
 */
export function StewardReviewQueue({
  items,
  conceptNameById,
  onReviewProposal,
}: StewardReviewQueueProps) {
  const { token } = theme.useToken();

  if (items.length === 0) {
    return (
      <div className="py-10" data-testid="steward-queue-empty">
        <Empty description="暂无待审批申请" />
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid="steward-review-queue">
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
            data-testid={`steward-proposal-item-${proposal.proposal_id}`}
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
                  申请人：{proposal.submitter_name ?? proposal.submitter_user_id}
                </Typography.Text>
                <Typography.Text type="secondary">
                  · {formatLocalDateTime(proposal.created_at)}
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

            <Button
              type="primary"
              size="small"
              icon={<ClipboardCheck />}
              onClick={() => onReviewProposal(proposal)}
              data-testid={`btn-review-proposal-${proposal.proposal_id}`}
            >
              审批
            </Button>
          </div>
        );
      })}
    </div>
  );
}
