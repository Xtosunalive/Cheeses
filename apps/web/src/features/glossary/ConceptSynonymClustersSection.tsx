import { ApiClientError, apiClient } from "@/lib/api-client";
import { isProposalQueuedResponse } from "@/lib/api-client-m17";
import { useAuthorDisplay } from "@/lib/author-display";
import { toast } from "@/lib/toast";
import type { ConceptSynonymClusterView } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Popconfirm, Tag, Typography, theme } from "antd";
import { DetailSectionLabel } from "./ConceptDetailReadSections";

export interface ConceptSynonymClustersSectionProps {
  readonly clusters: readonly ConceptSynonymClusterView[];
  readonly fileSha256: string;
  readonly disabled: boolean;
}

/**
 * 概念详情 Tab 2「术语」→ 同义归并候选区块（v2.0 M18 / 契约 07 §4.1）：
 * - 展示挂在本已确认概念上的同人/跨人同义归并候选（脱敏视图，绝不暴露他人私有原文路径）；
 * - 跨人归并附双端/多端作者部门角色消歧（`姓名（部门 · 角色）`）与中性「跨人归并」徽章；
 * - 若已生成待审批的 Steward 提案，展示「已提交审批」状态；否则支持原地发起「并入本概念」
 *   （Contributor 跨人由后端自动转 202 提案，Owner/Steward 直落）或「拆开」。
 */
export function ConceptSynonymClustersSection({
  clusters,
  fileSha256,
  disabled,
}: ConceptSynonymClustersSectionProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const { displayAuthor } = useAuthorDisplay();

  const acceptMutation = useMutation({
    mutationFn: (clusterId: string) =>
      apiClient.acceptCluster(clusterId, {
        mode: "attach_certified",
        expected_file_sha256: fileSha256,
      }),
    onSuccess: async (res) => {
      if (isProposalQueuedResponse(res)) {
        toast.info("已提交跨人同义归并申请，等待域维护者审批");
      } else {
        toast.success("已将候选词并入本概念的别名与出处");
      }
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "并入同义候选失败，请重试。");
    },
  });

  const splitMutation = useMutation({
    mutationFn: (clusterId: string) => apiClient.splitCluster(clusterId),
    onSuccess: async () => {
      toast.success("已拆开同义归并建议");
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "拆开归并建议失败，请重试。");
    },
  });

  if (clusters.length === 0) {
    return null;
  }

  return (
    <section className="space-y-3" data-testid="concept-terms-clusters-section">
      <DetailSectionLabel label="同义归并候选" meta={clusters.length} />
      <div className="space-y-2">
        {clusters.map((cluster) => {
          const authorLabels = cluster.author_user_ids
            .map((uid) => displayAuthor(uid))
            .filter((label): label is string => Boolean(label));
          const isAccepting =
            acceptMutation.isPending && acceptMutation.variables === cluster.cluster_id;
          const isSplitting =
            splitMutation.isPending && splitMutation.variables === cluster.cluster_id;

          return (
            <div
              key={cluster.cluster_id}
              className="flex flex-wrap items-start justify-between gap-3 rounded-lg px-3 py-2.5"
              style={{
                background: token.colorFillQuaternary,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
              data-testid="term-synonym-cluster-item"
              data-cluster-id={cluster.cluster_id}
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Typography.Text strong>{cluster.member_names.join("、")}</Typography.Text>
                  {cluster.cross_author ? (
                    <Tag style={{ marginInlineEnd: 0 }} data-testid="term-cluster-cross-badge">
                      跨人归并
                    </Tag>
                  ) : null}
                  {cluster.proposal_id ? (
                    <Tag style={{ marginInlineEnd: 0 }} data-testid="term-cluster-pending-proposal">
                      已提交审批
                    </Tag>
                  ) : null}
                </div>
                {cluster.rationale ? (
                  <Typography.Text type="secondary" className="block">
                    依据：{cluster.rationale}
                  </Typography.Text>
                ) : null}
                {authorLabels.length > 0 ? (
                  <Typography.Text
                    type="secondary"
                    className="block"
                    data-testid="term-cluster-authors"
                  >
                    涉及作者：{authorLabels.join(" / ")}
                  </Typography.Text>
                ) : null}
              </div>

              {!disabled && !cluster.proposal_id ? (
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="primary"
                    size="small"
                    loading={isAccepting}
                    onClick={() => acceptMutation.mutate(cluster.cluster_id)}
                    data-testid="btn-term-cluster-accept"
                  >
                    并入本概念
                  </Button>
                  {!cluster.cross_author ? (
                    <Popconfirm
                      title="确认拆开该同义归并建议？"
                      okText="拆开"
                      cancelText="取消"
                      onConfirm={() => splitMutation.mutate(cluster.cluster_id)}
                    >
                      <Button
                        size="small"
                        loading={isSplitting}
                        data-testid="btn-term-cluster-split"
                      >
                        拆开
                      </Button>
                    </Popconfirm>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
