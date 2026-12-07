import { ApiClientError, apiClient } from "@/lib/api-client";
import { isProposalQueuedResponse } from "@/lib/api-client-m17";
import { toast } from "@/lib/toast";
import type { ConceptCard, SynonymCluster } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Popconfirm, Typography, theme } from "antd";
import { useEffect, useRef, useState } from "react";
import { useDetailTileStyle } from "./evidence-line";

export interface SynonymClusterGroupsProps {
  clusters: SynonymCluster[];
  /** 当前待确认页签的卡片列表（用于把 pending_key / concept_id 解析为展示名）。 */
  items: ConceptCard[];
  onOpenPending: (pendingKey: string) => void;
  /** 点击「并入已有概念」组的主词时打开对应已确认概念详情。 */
  onOpenConcept?: (conceptId: string) => void;
}

type ClusterAction =
  | { kind: "merge"; clusterId: string }
  | { kind: "attach"; clusterId: string; primaryKey: string }
  | { kind: "split"; clusterId: string };

/**
 * 待确认页签顶部的同义归并建议折叠组（M9 契约 07 §2.2）：
 * 每组一张卡展示主词 + 依据 + 成员摘录，提供「合并为同一概念 / 并入已有概念 / 拆开独立」
 * 三个动作；采纳与拆开都只写派生层（SQLite），绝不直接改写用户原始 .md。
 */
export function SynonymClusterGroups({
  clusters,
  items,
  onOpenPending,
  onOpenConcept,
}: SynonymClusterGroupsProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const tileStyle = useDetailTileStyle();

  // attach_certified 组主词是已确认概念 ID：待确认页签卡片列表不含它，按需拉取详情把
  // UUID 解析为概念名，避免界面裸露底层标识（拉取失败保持 UUID 兜底，不阻塞渲染）。
  const [certifiedNameById, setCertifiedNameById] = useState<Record<string, string>>({});
  const inFlightNameIdsRef = useRef<Set<string>>(new Set());

  const nameByPendingKey = new Map<string, string>();
  const excerptByPendingKey = new Map<string, string | undefined>();
  const nameByConceptId = new Map<string, string>();
  for (const card of items) {
    if (card.certification === "pending" && card.pending_key) {
      nameByPendingKey.set(card.pending_key, card.name);
      excerptByPendingKey.set(card.pending_key, card.first_evidence_excerpt);
    } else {
      nameByConceptId.set(card.id, card.name);
    }
  }

  useEffect(() => {
    const conceptIdsInItems = new Set<string>();
    for (const card of items) {
      if (!(card.certification === "pending" && card.pending_key)) {
        conceptIdsInItems.add(card.id);
      }
    }
    const missingIds = new Set<string>();
    for (const cluster of clusters) {
      if (cluster.target_mode !== "attach_certified") continue;
      const conceptId = cluster.primary_key;
      if (conceptIdsInItems.has(conceptId) || certifiedNameById[conceptId] !== undefined) continue;
      if (inFlightNameIdsRef.current.has(conceptId)) continue;
      missingIds.add(conceptId);
    }
    if (missingIds.size === 0) return;
    for (const conceptId of missingIds) inFlightNameIdsRef.current.add(conceptId);
    let cancelled = false;
    void Promise.all(
      Array.from(missingIds).map(async (conceptId) => {
        try {
          const detail = await apiClient.getConceptDetail(conceptId);
          return [conceptId, detail.concept.name] as const;
        } catch {
          return null;
        }
      }),
    ).then((entries) => {
      for (const conceptId of missingIds) inFlightNameIdsRef.current.delete(conceptId);
      if (cancelled) return;
      const resolved = entries.filter(
        (entry): entry is readonly [string, string] => entry !== null,
      );
      if (resolved.length > 0) {
        setCertifiedNameById((prev) => ({ ...prev, ...Object.fromEntries(resolved) }));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [clusters, items, certifiedNameById]);

  const resolvePrimaryName = (cluster: SynonymCluster): string =>
    cluster.target_mode === "merge_pending"
      ? (nameByPendingKey.get(cluster.primary_key) ?? cluster.primary_key)
      : (nameByConceptId.get(cluster.primary_key) ??
        certifiedNameById[cluster.primary_key] ??
        cluster.primary_key);

  const resolveMemberName = (memberKey: string): string =>
    nameByPendingKey.get(memberKey) ?? memberKey;

  const actionMutation = useMutation({
    mutationFn: async (action: ClusterAction) => {
      switch (action.kind) {
        case "merge":
          return {
            action,
            data: await apiClient.acceptCluster(action.clusterId, { mode: "merge_pending" }),
          };
        case "attach": {
          // 归入已确认概念须带该概念页磁盘指纹（服务端按指纹防外部改动冲突）。
          const detail = await apiClient.getConceptDetail(action.primaryKey);
          return {
            action,
            data: await apiClient.acceptCluster(action.clusterId, {
              mode: "attach_certified",
              expected_file_sha256: detail.file_sha256,
            }),
          };
        }
        case "split":
          return { action, data: await apiClient.splitCluster(action.clusterId) };
      }
    },
    onSuccess: async ({ action, data }) => {
      if (isProposalQueuedResponse(data)) {
        toast.info("已提交同义归并申请，等待域维护者审批");
        await queryClient.invalidateQueries();
        return;
      }
      switch (action.kind) {
        case "merge":
          toast.success("归并建议已采纳，成员已合并为同一概念");
          break;
        case "attach":
          toast.success("归并建议已采纳，成员别名已并入已有概念");
          break;
        case "split":
          toast.success("已拆开，成员保持各自独立");
          break;
      }
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "操作失败，请重试。");
    },
  });

  const isActionBusy = (action: ClusterAction): boolean =>
    actionMutation.isPending && actionMutation.variables?.clusterId === action.clusterId;

  return (
    <div className="space-y-3" data-testid="synonym-cluster-groups">
      {clusters.map((cluster) => {
        const primaryName = resolvePrimaryName(cluster);
        return (
          <Card
            key={cluster.cluster_id}
            size="small"
            data-testid="synonym-cluster-card"
            data-cluster-id={cluster.cluster_id}
            data-target-mode={cluster.target_mode}
            title={
              <span className="inline-flex min-w-0 items-center gap-2">
                {cluster.target_mode === "attach_certified" && onOpenConcept ? (
                  <Button
                    type="link"
                    size="small"
                    className="max-w-full min-w-0 truncate px-0! font-semibold"
                    onClick={() => onOpenConcept(cluster.primary_key)}
                    data-testid="synonym-cluster-primary-name"
                  >
                    {primaryName}
                  </Button>
                ) : (
                  <span className="truncate font-semibold" style={{ color: token.colorText }}>
                    {primaryName}
                  </span>
                )}
                {/* 模式由底部主按钮唯一表达，不再另挂同义 Tag */}
              </span>
            }
          >
            <div className="space-y-2">
              {cluster.rationale ? (
                <Typography.Text type="secondary" className="block break-words">
                  归并依据：{cluster.rationale}
                </Typography.Text>
              ) : null}

              <div className="space-y-1.5">
                {cluster.member_pending_keys.map((memberKey) => {
                  const excerpt = excerptByPendingKey.get(memberKey);
                  return (
                    <div
                      key={memberKey}
                      className="flex items-start justify-between gap-3 px-3 py-2"
                      style={tileStyle}
                      data-testid="synonym-cluster-member"
                    >
                      <div className="min-w-0">
                        {/* 成员名即入口，不再另设同动作「查看」按钮 */}
                        <Button
                          type="link"
                          size="small"
                          className="px-0! font-medium"
                          style={{ color: token.colorText }}
                          onClick={() => onOpenPending(memberKey)}
                        >
                          {resolveMemberName(memberKey)}
                        </Button>
                        <Typography.Text type="secondary" className="mt-0.5 block truncate">
                          {excerpt ? `摘录：「${excerpt}」` : "暂无来源摘录"}
                        </Typography.Text>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                {cluster.target_mode === "merge_pending" ? (
                  <Button
                    type="primary"
                    size="small"
                    loading={isActionBusy({ kind: "merge", clusterId: cluster.cluster_id })}
                    onClick={() =>
                      actionMutation.mutate({ kind: "merge", clusterId: cluster.cluster_id })
                    }
                    data-testid="btn-merge-cluster"
                  >
                    合并为同一概念
                  </Button>
                ) : (
                  <Button
                    type="primary"
                    size="small"
                    loading={isActionBusy({
                      kind: "attach",
                      clusterId: cluster.cluster_id,
                      primaryKey: cluster.primary_key,
                    })}
                    onClick={() =>
                      actionMutation.mutate({
                        kind: "attach",
                        clusterId: cluster.cluster_id,
                        primaryKey: cluster.primary_key,
                      })
                    }
                    data-testid="btn-attach-cluster"
                  >
                    并入已有概念
                  </Button>
                )}
                <Popconfirm
                  title="拆开后成员将不再出现在归并建议里，确认拆开？"
                  okText="拆开独立"
                  cancelText="取消"
                  onConfirm={() =>
                    actionMutation.mutate({ kind: "split", clusterId: cluster.cluster_id })
                  }
                >
                  <Button
                    size="small"
                    loading={isActionBusy({ kind: "split", clusterId: cluster.cluster_id })}
                    data-testid="btn-split-cluster"
                  >
                    拆开独立
                  </Button>
                </Popconfirm>
              </div>
            </div>
          </Card>
        );
      })}
    </div>
  );
}

/** 归并建议已涉及的 `pending_key`（主词 + 全部成员）：这些候选不在下方分组行里重复出现。 */
export function collectClusterPendingKeys(clusters: readonly SynonymCluster[]): Set<string> {
  const keys = new Set<string>();
  for (const cluster of clusters) {
    keys.add(cluster.primary_key);
    for (const memberKey of cluster.member_pending_keys) {
      keys.add(memberKey);
    }
  }
  return keys;
}
