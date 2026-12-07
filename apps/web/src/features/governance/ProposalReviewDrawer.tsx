import { ApiClientError, apiClient } from "@/lib/api-client";
import { formatLocalDateTime } from "@/lib/format-time";
import { toast } from "@/lib/toast";
import type { ChangeProposal } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Descriptions, Drawer, Input, Space, Tag, Typography, theme } from "antd";
import { Check, Undo2, X } from "lucide-react";
import { useState } from "react";
import {
  PROPOSAL_STATUS_META,
  formatActionLabel,
  formatFieldLabel,
  formatPatchValuePreview,
  getProposalTargetTitle,
} from "./governanceLabels";

export interface ProposalReviewDrawerProps {
  proposal: ChangeProposal | null;
  mode: "mine" | "steward";
  conceptNameById?: ReadonlyMap<string, string>;
  domainNameById?: ReadonlyMap<string, string>;
  onClose: () => void;
  onOpenConcept?: (conceptId: string) => void;
}

/**
 * v2.0 M17 变更申请审批抽屉（ADR-088 / ADR-091）：
 * - 展示目标概念、修改摘要、申请人、基线状态（含待审批 / 已过期提示）；
 * - Steward 模式支持填写审批意见并执行批准 / 驳回；
 * - 本人申请模式支持撤回待审批申请。
 */
export function ProposalReviewDrawer({
  proposal,
  mode,
  conceptNameById,
  domainNameById,
  onClose,
  onOpenConcept,
}: ProposalReviewDrawerProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const [comment, setComment] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [localSuperseded, setLocalSuperseded] = useState(false);
  const [prevProposalId, setPrevProposalId] = useState<string | undefined>(proposal?.proposal_id);

  if (proposal?.proposal_id !== prevProposalId) {
    setPrevProposalId(proposal?.proposal_id);
    setComment("");
    setActionError(null);
    setLocalSuperseded(false);
  }

  const approveMutation = useMutation({
    mutationFn: (id: string) =>
      apiClient.approveGovernanceProposal(id, comment.trim() ? { comment: comment.trim() } : {}),
    onSuccess: async () => {
      setActionError(null);
      toast.success("已批准并合并该申请");
      await queryClient.invalidateQueries();
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiClientError && err.code === "PROPOSAL_SUPERSEDED") {
        setLocalSuperseded(true);
        void queryClient.invalidateQueries();
      }
      setActionError(err instanceof ApiClientError ? err.message : "批准申请失败，请重试。");
    },
  });

  const rejectMutation = useMutation({
    mutationFn: (id: string) =>
      apiClient.rejectGovernanceProposal(id, comment.trim() ? { comment: comment.trim() } : {}),
    onSuccess: async () => {
      setActionError(null);
      toast.success("已驳回该变更申请");
      await queryClient.invalidateQueries();
      onClose();
    },
    onError: (err) => {
      setActionError(err instanceof ApiClientError ? err.message : "驳回申请失败，请重试。");
    },
  });

  const withdrawMutation = useMutation({
    mutationFn: (id: string) => apiClient.withdrawGovernanceProposal(id),
    onSuccess: async () => {
      setActionError(null);
      toast.success("已撤回该变更申请");
      await queryClient.invalidateQueries();
      onClose();
    },
    onError: (err) => {
      setActionError(err instanceof ApiClientError ? err.message : "撤回申请失败，请重试。");
    },
  });

  const isBusy =
    approveMutation.isPending || rejectMutation.isPending || withdrawMutation.isPending;

  const effectiveStatus = localSuperseded ? "superseded" : proposal?.status;
  const statusMeta = effectiveStatus ? PROPOSAL_STATUS_META[effectiveStatus] : null;
  const patchEntries = proposal ? Object.entries(proposal.patch_payload ?? {}) : [];
  const canReview = mode === "steward" && effectiveStatus === "pending";
  const canWithdraw = mode === "mine" && effectiveStatus === "pending";
  const targetTitle = proposal ? getProposalTargetTitle(proposal, conceptNameById) : "";

  return (
    <Drawer
      open={Boolean(proposal)}
      onClose={onClose}
      title={proposal ? `申请单 · ${targetTitle}` : "申请单详情"}
      width={540}
      destroyOnHidden
    >
      {proposal ? (
        <div className="space-y-5" data-testid="proposal-review-drawer">
          {effectiveStatus === "superseded" ? (
            <Alert
              type="warning"
              showIcon
              title="基线已过期"
              description="该申请所基于的内容已被他人更新，已自动标记为过期，无法再直接批准。请基于最新内容重新提交。"
              data-testid="proposal-superseded-alert"
            />
          ) : null}

          <Descriptions
            column={1}
            size="small"
            bordered
            items={[
              {
                key: "target",
                label: "目标对象",
                children:
                  proposal.target_kind === "concept" &&
                  proposal.action_id !== "concept.create" &&
                  onOpenConcept ? (
                    <Button
                      type="link"
                      size="small"
                      className="h-auto p-0"
                      onClick={() => onOpenConcept(proposal.target_id)}
                    >
                      {targetTitle}
                    </Button>
                  ) : (
                    targetTitle
                  ),
              },
              {
                key: "action",
                label: "申请类型",
                children: formatActionLabel(proposal.action_id),
              },
              {
                key: "status",
                label: "当前状态",
                children: statusMeta ? (
                  <Tag color={statusMeta.color} data-testid="proposal-drawer-status">
                    {statusMeta.label}
                  </Tag>
                ) : null,
              },
              {
                key: "submitter",
                label: "申请人",
                children: proposal.submitter_name ?? proposal.submitter_user_id,
              },
              {
                key: "created_at",
                label: "提交时间",
                children: formatLocalDateTime(proposal.created_at, { withSeconds: true }),
              },
              ...(proposal.reviewer_user_id
                ? [
                    {
                      key: "reviewer",
                      label: "审批人",
                      children: proposal.reviewer_name ?? proposal.reviewer_user_id,
                    },
                  ]
                : []),
              ...(proposal.review_comment
                ? [
                    {
                      key: "review_comment",
                      label: effectiveStatus === "pending" ? "申请说明" : "审批意见",
                      children: proposal.review_comment,
                    },
                  ]
                : []),
            ]}
          />

          {proposal.conflict_fields.length > 0 ? (
            <div className="space-y-1.5">
              <Typography.Text type="secondary">涉及冲突字段</Typography.Text>
              <div>
                <Space size={[6, 6]} wrap>
                  {proposal.conflict_fields.map((field) => (
                    <Tag key={field} color="warning">
                      {formatFieldLabel(field)}
                    </Tag>
                  ))}
                </Space>
              </div>
            </div>
          ) : null}

          <div className="space-y-2">
            <Typography.Text type="secondary">拟变更内容摘要</Typography.Text>
            <div
              className="space-y-2 rounded-lg p-3"
              style={{
                background: token.colorBgLayout,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              {patchEntries.filter(
                ([field]) => field !== "expected_file_sha256" && field !== "base_file_sha256",
              ).length === 0 ? (
                <Typography.Text type="secondary">无字段改动详情</Typography.Text>
              ) : (
                patchEntries
                  .filter(
                    ([field]) => field !== "expected_file_sha256" && field !== "base_file_sha256",
                  )
                  .map(([field, val]) => (
                    <div key={field} className="space-y-0.5">
                      <Typography.Text strong>{formatFieldLabel(field)}</Typography.Text>
                      <Typography.Paragraph className="m-0!" type="secondary">
                        {formatPatchValuePreview(val, field, conceptNameById, domainNameById)}
                      </Typography.Paragraph>
                    </div>
                  ))
              )}
            </div>
          </div>

          {actionError ? <Alert type="error" showIcon title={actionError} /> : null}

          {canReview ? (
            <div className="space-y-3 pt-2">
              <div>
                <Typography.Text type="secondary" className="mb-1 block">
                  审批意见（可选）
                </Typography.Text>
                <Input.TextArea
                  rows={3}
                  maxLength={500}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="填写批准说明或驳回理由"
                  disabled={isBusy}
                  data-testid="proposal-review-comment"
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  danger
                  icon={<X />}
                  loading={rejectMutation.isPending}
                  disabled={isBusy}
                  onClick={() => rejectMutation.mutate(proposal.proposal_id)}
                  data-testid="btn-reject-proposal"
                >
                  驳回
                </Button>
                <Button
                  type="primary"
                  icon={<Check />}
                  loading={approveMutation.isPending}
                  disabled={isBusy}
                  onClick={() => approveMutation.mutate(proposal.proposal_id)}
                  data-testid="btn-approve-proposal"
                >
                  批准并合并
                </Button>
              </div>
            </div>
          ) : null}

          {canWithdraw ? (
            <div className="flex justify-end pt-2">
              <Button
                danger
                icon={<Undo2 />}
                loading={withdrawMutation.isPending}
                disabled={isBusy}
                onClick={() => withdrawMutation.mutate(proposal.proposal_id)}
                data-testid="btn-withdraw-proposal"
              >
                撤回申请
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </Drawer>
  );
}
