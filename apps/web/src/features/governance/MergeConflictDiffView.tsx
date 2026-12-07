import { ApiClientError, apiClient } from "@/lib/api-client";
import { toast } from "@/lib/toast";
import type { ChangeProposal } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Input, Space, Tag, Typography, theme } from "antd";
import { GitPullRequestArrow } from "lucide-react";
import { useState } from "react";
import { formatFieldLabel } from "./governanceLabels";

export interface MergeConflictDiffViewProps {
  conceptId: string;
  conceptName: string;
  conflictFields: string[];
  baseFileSha256: string;
  baseSnapshot?: Record<string, unknown>;
  patchPayload: Record<string, unknown>;
  actionId?: string;
  onProposalCreated?: (proposal: ChangeProposal) => void;
}

/**
 * v2.0 M17 409 字段级碰撞展示与「一键转提案」面板（ADR-088 / ADR-091）：
 * 当 3-Way 自动合并检测到同字段并发碰撞时，展示冲突字段并允许用户一键提交变更提案交由 Steward 审阅。
 */
export function MergeConflictDiffView({
  conceptId,
  conceptName,
  conflictFields,
  baseFileSha256,
  baseSnapshot,
  patchPayload,
  actionId = "concept.update",
  onProposalCreated,
}: MergeConflictDiffViewProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const [comment, setComment] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);

  const createProposalMutation = useMutation({
    mutationFn: () =>
      apiClient.createGovernanceProposal({
        target_kind: "concept",
        target_id: conceptId,
        action_id: actionId,
        base_file_sha256: baseFileSha256,
        base_snapshot: baseSnapshot ?? {},
        patch_payload: patchPayload,
        conflict_fields: conflictFields,
        ...(comment.trim() ? { comment: comment.trim() } : {}),
      }),
    onSuccess: async (res) => {
      setSubmitError(null);
      toast.success("已转为变更提案，等待域维护者审阅");
      await queryClient.invalidateQueries();
      onProposalCreated?.(res.proposal);
    },
    onError: (err) => {
      setSubmitError(err instanceof ApiClientError ? err.message : "提交变更提案失败，请重试。");
    },
  });

  return (
    <div className="space-y-3" data-testid="merge-conflict-diff-view">
      <Alert
        type="warning"
        showIcon
        title={`概念「${conceptName}」存在字段并发修改冲突`}
        description="多人同时修改了相同字段，为防止覆盖他人成果，本次直接保存已被拦截。你可以一键转为变更提案，交由域维护者审阅合并。"
      />

      {conflictFields.length > 0 ? (
        <div
          className="rounded-lg p-3"
          style={{
            background: token.colorBgLayout,
            border: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <Typography.Text type="secondary" className="mb-2 block">
            冲突字段（{conflictFields.length} 项）
          </Typography.Text>
          <Space size={[6, 6]} wrap>
            {conflictFields.map((field) => (
              <Tag key={field} color="warning" data-testid={`conflict-field-${field}`}>
                {formatFieldLabel(field)}
              </Tag>
            ))}
          </Space>
        </div>
      ) : null}

      <div>
        <Typography.Text type="secondary" className="mb-1 block">
          提案说明（可选）
        </Typography.Text>
        <Input.TextArea
          rows={2}
          maxLength={500}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          placeholder="补充修改原因或合并建议，方便域维护者判断"
          data-testid="input-conflict-proposal-comment"
        />
      </div>

      {submitError ? <Alert type="error" showIcon title={submitError} /> : null}

      <div className="flex justify-end">
        <Button
          type="primary"
          icon={<GitPullRequestArrow />}
          loading={createProposalMutation.isPending}
          onClick={() => createProposalMutation.mutate()}
          data-testid="btn-convert-to-proposal"
        >
          {createProposalMutation.isPending ? "提交提案中..." : "一键转提案"}
        </Button>
      </div>
    </div>
  );
}
