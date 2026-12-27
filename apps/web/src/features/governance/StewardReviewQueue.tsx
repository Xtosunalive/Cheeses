import { formatLocalDateTime } from "@/lib/format-time";
import type { ChangeProposal } from "@cheeses/shared";
import { Button, Empty, Typography, theme } from "antd";
import {
  PROPOSAL_STATUS_META,
  formatActionLabel,
  formatFieldLabel,
  formatRiskTierLabel,
  getProposalStatusDotTone,
  getProposalTargetTitle,
} from "./governanceLabels";

export interface StewardReviewQueueProps {
  items: ChangeProposal[];
  conceptNameById?: ReadonlyMap<string, string>;
  onReviewProposal: (proposal: ChangeProposal) => void;
}

/**
 * 「待我审批（Steward 队列）」列表：
 * 发丝线分层紧凑行，展示目标、风险门分级、状态圆点、申请人与冲突字段。
 */
export function StewardReviewQueue({
  items,
  conceptNameById,
  onReviewProposal,
}: StewardReviewQueueProps) {
  const { token } = theme.useToken();
  const dotColors = {
    warning: token.colorWarning,
    success: token.colorSuccess,
    error: token.colorError,
    neutral: token.colorTextTertiary,
  } as const;

  if (items.length === 0) {
    return (
      <div className="py-10" data-testid="steward-queue-empty">
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无待审批申请" />
      </div>
    );
  }

  return (
    <div className="space-y-2" data-testid="steward-review-queue">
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
            data-testid={`steward-proposal-item-${proposal.proposal_id}`}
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
                <Typography.Text className="micro" style={{ color: token.colorTextTertiary }}>
                  申请人：{proposal.submitter_name ?? proposal.submitter_user_id}
                </Typography.Text>
                <Typography.Text
                  className="micro tabular-nums"
                  style={{ color: token.colorTextTertiary }}
                >
                  {formatLocalDateTime(proposal.created_at)}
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

            <Button
              type="primary"
              size="small"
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
