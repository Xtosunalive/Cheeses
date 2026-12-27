import { ApiClientError, apiClient } from "@/lib/api-client";
import { toast } from "@/lib/toast";
import type { ChangeProposal } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert, Drawer, Input, Typography, theme } from "antd";
import { useState } from "react";
import {
  ProposalDiffSection,
  ProposalDrawerFooter,
  ProposalMetaSummary,
} from "./ProposalDrawerSections";
import { getProposalTargetTitle } from "./governanceLabels";

export interface ProposalReviewDrawerProps {
  proposal: ChangeProposal | null;
  mode: "mine" | "steward";
  conceptNameById?: ReadonlyMap<string, string>;
  domainNameById?: ReadonlyMap<string, string>;
  onClose: () => void;
  onOpenConcept?: (conceptId: string) => void;
}

/**
 * 变更申请审批抽屉：
 * 展示风险分级、前后值对比、审批意见与驳回 Popconfirm / 批准合并动作。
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
  const canReview = mode === "steward" && effectiveStatus === "pending";
  const canWithdraw = mode === "mine" && effectiveStatus === "pending";
  const targetTitle = proposal ? getProposalTargetTitle(proposal, conceptNameById) : "";

  return (
    <Drawer
      key={proposal?.proposal_id ?? "empty"}
      open={Boolean(proposal)}
      onClose={onClose}
      title={proposal ? `申请单：${targetTitle}` : "申请单详情"}
      width={540}
      destroyOnHidden
      footer={
        proposal ? (
          <ProposalDrawerFooter
            canReview={canReview}
            canWithdraw={canWithdraw}
            isBusy={isBusy}
            rejectPending={rejectMutation.isPending}
            approvePending={approveMutation.isPending}
            withdrawPending={withdrawMutation.isPending}
            onReject={() => rejectMutation.mutate(proposal.proposal_id)}
            onApprove={() => approveMutation.mutate(proposal.proposal_id)}
            onWithdraw={() => withdrawMutation.mutate(proposal.proposal_id)}
          />
        ) : null
      }
    >
      {proposal && effectiveStatus ? (
        <div className="space-y-4" data-testid="proposal-review-drawer">
          {effectiveStatus === "superseded" ? (
            <Alert
              type="warning"
              showIcon
              title="基线已过期"
              description="该申请所基于的内容已被他人更新，已自动标记为过期，无法再直接批准。请基于最新内容重新提交。"
              data-testid="proposal-superseded-alert"
            />
          ) : null}

          <ProposalMetaSummary
            proposal={proposal}
            effectiveStatus={effectiveStatus}
            targetTitle={targetTitle}
            onOpenConcept={onOpenConcept}
          />

          <ProposalDiffSection
            proposal={proposal}
            conceptNameById={conceptNameById}
            domainNameById={domainNameById}
          />

          {actionError ? <Alert type="error" showIcon title={actionError} /> : null}

          {canReview ? (
            <div className="space-y-1.5">
              <Typography.Text className="micro" style={{ color: token.colorTextTertiary }}>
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
          ) : null}
        </div>
      ) : null}
    </Drawer>
  );
}
