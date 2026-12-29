import { formatLocalDateTime } from "@/lib/format-time";
import type { ChangeProposal, ProposalStatus } from "@cheeses/shared";
import { Button, Popconfirm, Typography, theme } from "antd";
import {
  PROPOSAL_STATUS_META,
  formatActionLabel,
  formatFieldLabel,
  formatPatchValuePreview,
  formatRiskTierLabel,
  getProposalStatusDotTone,
  getProposalTargetTitle,
} from "./governanceLabels";

export function ProposalMetaSummary({
  proposal,
  effectiveStatus,
  targetTitle,
  onOpenConcept,
}: {
  proposal: ChangeProposal;
  effectiveStatus: ProposalStatus;
  targetTitle: string;
  onOpenConcept?: (conceptId: string) => void;
}) {
  const { token } = theme.useToken();
  const statusMeta = PROPOSAL_STATUS_META[effectiveStatus];
  const dotColors = {
    warning: token.colorWarning,
    success: token.colorSuccess,
    error: token.colorError,
    neutral: token.colorTextTertiary,
  } as const;
  const dotColor = dotColors[getProposalStatusDotTone(effectiveStatus)];
  const canJumpConcept =
    proposal.target_kind === "concept" &&
    proposal.action_id !== "concept.create" &&
    Boolean(onOpenConcept);

  return (
    <div
      className="space-y-2.5 rounded-[10px] p-3.5"
      style={{
        background: token.colorBgLayout,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {canJumpConcept ? (
            <Button
              type="link"
              size="small"
              className="h-auto p-0 font-semibold"
              onClick={() => onOpenConcept?.(proposal.target_id)}
            >
              {targetTitle}
            </Button>
          ) : (
            <Typography.Text strong>{targetTitle}</Typography.Text>
          )}
          <span
            className="micro rounded px-1.5 py-0.5"
            style={{
              background: token.colorBgContainer,
              color: token.colorTextSecondary,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
            data-testid="proposal-drawer-risk-tier"
          >
            {formatRiskTierLabel(proposal.risk_tier)}
          </span>
        </div>
        <span
          className="micro inline-flex items-center gap-1.5"
          style={{ color: token.colorTextSecondary }}
          data-testid="proposal-drawer-status"
        >
          <span
            aria-hidden="true"
            className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ background: dotColor }}
          />
          <span>{statusMeta.label}</span>
        </span>
      </div>

      <div
        className="micro flex flex-wrap items-center gap-x-4 gap-y-1"
        style={{ color: token.colorTextTertiary }}
      >
        <span>类型：{formatActionLabel(proposal.action_id)}</span>
        <span>申请人：{proposal.submitter_name ?? proposal.submitter_user_id}</span>
        <span className="tabular-nums">
          提交：{formatLocalDateTime(proposal.created_at, { withSeconds: true })}
        </span>
        {proposal.reviewer_user_id ? (
          <span>审批人：{proposal.reviewer_name ?? proposal.reviewer_user_id}</span>
        ) : null}
      </div>

      {proposal.review_comment ? (
        <div
          className="micro pt-2"
          style={{
            borderTop: `1px solid ${token.colorBorderSecondary}`,
            color: token.colorTextSecondary,
          }}
        >
          {effectiveStatus === "pending" ? "申请说明：" : "审批意见："}
          {proposal.review_comment}
        </div>
      ) : null}
    </div>
  );
}

export function ProposalDiffSection({
  proposal,
  conceptNameById,
  domainNameById,
}: {
  proposal: ChangeProposal;
  conceptNameById?: ReadonlyMap<string, string>;
  domainNameById?: ReadonlyMap<string, string>;
}) {
  const { token } = theme.useToken();
  const baseSnapshot = proposal.base_snapshot ?? {};
  const targetTitle = getProposalTargetTitle(proposal, conceptNameById);
  const conflictSet = new Set(proposal.conflict_fields);
  const diffEntries = Object.entries(proposal.patch_payload ?? {}).filter(
    ([field]) => field !== "expected_file_sha256" && field !== "base_file_sha256",
  );
  const changedEntries = diffEntries.filter(([field, nextValue]) => {
    if (proposal.action_id === "concept.create") return true;
    if (!Object.prototype.hasOwnProperty.call(baseSnapshot, field)) return true;
    return JSON.stringify(baseSnapshot[field]) !== JSON.stringify(nextValue);
  });
  const changedFieldLabels = changedEntries.map(([field]) => formatFieldLabel(field));
  const impactSummary =
    proposal.target_kind === "relation"
      ? `关系：${targetTitle}`
      : proposal.target_kind === "cluster"
        ? `同名合并组：${targetTitle}`
        : `概念：${targetTitle}`;

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Typography.Text className="micro font-medium" style={{ color: token.colorTextTertiary }}>
          变更前后对比
        </Typography.Text>
        {proposal.conflict_fields.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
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
        ) : null}
      </div>

      {diffEntries.length === 0 ? (
        <div
          className="rounded-[8px] p-3"
          style={{
            background: token.colorBgLayout,
            border: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <Typography.Text type="secondary">无字段改动详情</Typography.Text>
        </div>
      ) : (
        <div className="space-y-2.5">
          <div
            className="space-y-1 rounded-[8px] p-3"
            style={{
              background: token.colorBgLayout,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
            data-testid="proposal-change-summary"
          >
            <Typography.Text strong>本次改动</Typography.Text>
            <div className="micro" style={{ color: token.colorTextSecondary }}>
              来源：申请时基线 {proposal.base_file_sha256.slice(0, 8)}
              {proposal.conflict_fields.length > 0 ? "（当前内容已有并发变化）" : ""}
            </div>
            <div className="micro" style={{ color: token.colorTextSecondary }}>
              影响：{impactSummary}；字段：{changedFieldLabels.join("、") || "无"}
            </div>
          </div>
          {changedEntries.length === 0 ? (
            <div
              className="rounded-[8px] p-3"
              style={{
                background: token.colorBgLayout,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
              data-testid="proposal-no-field-changes"
            >
              <Typography.Text type="secondary">
                提交载荷与基线相同，无实际字段改动。
              </Typography.Text>
            </div>
          ) : null}
          {changedEntries.map(([field, nextVal]) => {
            const hasBefore = Object.prototype.hasOwnProperty.call(baseSnapshot, field);
            const beforeText = hasBefore
              ? formatPatchValuePreview(baseSnapshot[field], field, conceptNameById, domainNameById)
              : proposal.action_id === "concept.create"
                ? "（新建，无原值）"
                : "（未提供原值）";
            const afterText = formatPatchValuePreview(
              nextVal,
              field,
              conceptNameById,
              domainNameById,
            );
            return (
              <div
                key={field}
                className="space-y-2 rounded-[10px] p-3"
                style={{
                  background: token.colorBgContainer,
                  border: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <Typography.Text strong>{formatFieldLabel(field)}</Typography.Text>
                  {conflictSet.has(field) ? (
                    <span
                      className="micro rounded px-1.5 py-0.5"
                      style={{
                        background: token.colorFillQuaternary,
                        color: token.colorTextSecondary,
                        border: `1px solid ${token.colorBorderSecondary}`,
                      }}
                    >
                      并发冲突
                    </span>
                  ) : null}
                </div>
                <div
                  className="rounded-[8px] px-3 py-2"
                  style={{
                    background: token.colorBgLayout,
                    border: `1px solid ${token.colorBorderSecondary}`,
                  }}
                >
                  <div className="micro mb-0.5" style={{ color: token.colorTextTertiary }}>
                    变更前
                  </div>
                  <Typography.Paragraph
                    className="m-0!"
                    style={{ color: token.colorTextSecondary }}
                  >
                    {beforeText}
                  </Typography.Paragraph>
                </div>
                <div
                  className="rounded-[8px] px-3 py-2"
                  style={{
                    background: token.colorBgContainer,
                    border: `1px solid ${token.colorPrimaryBorder}`,
                  }}
                >
                  <div className="micro mb-0.5" style={{ color: token.colorPrimary }}>
                    变更后
                  </div>
                  <Typography.Paragraph className="m-0!" style={{ color: token.colorText }}>
                    {afterText}
                  </Typography.Paragraph>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ProposalDrawerFooter({
  canReview,
  canWithdraw,
  isBusy,
  rejectPending,
  approvePending,
  withdrawPending,
  onReject,
  onApprove,
  onWithdraw,
}: {
  canReview: boolean;
  canWithdraw: boolean;
  isBusy: boolean;
  rejectPending: boolean;
  approvePending: boolean;
  withdrawPending: boolean;
  onReject: () => void;
  onApprove: () => void;
  onWithdraw: () => void;
}) {
  if (!canReview && !canWithdraw) return null;
  return (
    <div className="flex justify-end gap-2">
      {canReview ? (
        <>
          <Popconfirm
            title="确认驳回该变更申请？"
            description="驳回后申请单将关闭，需由申请人重新提交。"
            okText="确认驳回"
            cancelText="取消"
            okButtonProps={{ danger: true }}
            onConfirm={onReject}
          >
            <Button
              danger
              loading={rejectPending}
              disabled={isBusy}
              data-testid="btn-reject-proposal"
            >
              驳回
            </Button>
          </Popconfirm>
          <Button
            type="primary"
            loading={approvePending}
            disabled={isBusy}
            onClick={onApprove}
            data-testid="btn-approve-proposal"
          >
            批准并合并
          </Button>
        </>
      ) : (
        <Button
          danger
          loading={withdrawPending}
          disabled={isBusy}
          onClick={onWithdraw}
          data-testid="btn-withdraw-proposal"
        >
          撤回申请
        </Button>
      )}
    </div>
  );
}
