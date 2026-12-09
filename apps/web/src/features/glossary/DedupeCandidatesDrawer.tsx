import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { toast } from "@/lib/toast";
import type { DedupeCandidate } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  Checkbox,
  Drawer,
  Empty,
  Popconfirm,
  Progress,
  Spin,
  Tooltip,
  Typography,
  theme,
} from "antd";
import { ArrowLeftRight, ChevronDown, ChevronUp, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { DedupeAmbiguityNotice, ambiguityNoticeText } from "./DedupeAmbiguityNotice";
import { DedupeRefBlock } from "./DedupeRefBlock";
import {
  RelationImpactPreviewModal,
  type RelationImpactPreviewTarget,
} from "./RelationImpactPreviewModal";

export interface DedupeCandidatesDrawerProps {
  open: boolean;
  onClose: () => void;
  /** 域工作区内打开时限定扫描范围（缺省全库）。 */
  domainId?: string;
}

const MATCH_REASON_LABELS = {
  exact_norm: "名称归一匹配",
  fts_neighbor: "近邻召回",
  // v3.1 M25（ADR-104 / VAL-17）：别名词典召回桥接档（Wave 2 Agent-Web 接手抽屉细化）
  alias_glossary: "别名词典召回",
} as const;

/** 去重候选抽屉（v3.0 M23 / VAL-14）：扫描 → 逐条裁决 / 非歧义批量合并 / 永久忽略。 */
export function DedupeCandidatesDrawer({ open, onClose, domainId }: DedupeCandidatesDrawerProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [queuedFingerprints, setQueuedFingerprints] = useState<ReadonlySet<string>>(new Set());
  const [evidenceExpanded, setEvidenceExpanded] = useState<ReadonlySet<string>>(new Set());
  const [impactTarget, setImpactTarget] = useState<RelationImpactPreviewTarget | null>(null);

  const scanQuery = useQuery({
    queryKey: ["assist-dedupe-scan", domainId ?? null],
    queryFn: () => apiClient.scanDedupeCandidates(domainId ? { domain_id: domainId } : undefined),
    enabled: open,
  });

  // 打开即重置多选 / 展开与 202 已转审批标记（跨开合防串态，键 = fingerprint）。
  useEffect(() => {
    if (open) {
      setSelected(new Set());
      setQueuedFingerprints(new Set());
      setEvidenceExpanded(new Set());
      setImpactTarget(null);
    }
  }, [open]);

  const markQueued = (fingerprint: string) => {
    setQueuedFingerprints((prev) => new Set(prev).add(fingerprint));
  };

  const handleError = (err: unknown, fallback: string) => {
    toast.error(err instanceof ApiClientError ? err.message : fallback);
  };

  const toPairPayload = (c: DedupeCandidate) => ({
    fingerprint: c.fingerprint,
    left_ref_kind: c.left_ref.ref_kind,
    left_ref_id: c.left_ref.ref_id,
    right_ref_kind: c.right_ref.ref_kind,
    right_ref_id: c.right_ref.ref_id,
  });

  const rejectMutation = useMutation({
    mutationFn: (candidate: DedupeCandidate) =>
      apiClient.rejectDedupeCandidate(toPairPayload(candidate)),
    onSuccess: async () => {
      toast.success("已永久忽略该候选，以后不会再出现");
      // 全量失效联动缓存：概念列表 / 待确认徽标 / 图谱即时刷新（与 CreateRelationDialog 同口径）
      await queryClient.invalidateQueries();
    },
    onError: (err) => handleError(err, "忽略候选失败，请重试。"),
  });

  const acceptMutation = useMutation({
    mutationFn: (candidate: DedupeCandidate) =>
      apiClient.acceptDedupeCandidate(toPairPayload(candidate)),
    onSuccess: async (res) => {
      if (res.queued) {
        markQueued(res.fingerprint);
        toast.success("已转维护者审批");
      } else {
        toast.success("已合并为同一概念");
      }
      await queryClient.invalidateQueries();
    },
    onError: (err) => handleError(err, "合并候选失败，请重试。"),
  });

  const batchMutation = useMutation({
    mutationFn: (candidates: DedupeCandidate[]) =>
      apiClient.batchAcceptDedupeCandidates({ items: candidates.map(toPairPayload) }),
    onSuccess: async (res) => {
      for (const item of res.results) {
        if (item.queued) markQueued(item.fingerprint);
      }
      setSelected(new Set());
      toast.success(
        res.queued_count > 0
          ? `已合并 ${res.applied_count} 条，${res.queued_count} 条转维护者审批`
          : `已合并 ${res.applied_count} 条`,
      );
      await queryClient.invalidateQueries();
    },
    onError: (err) => handleError(err, "批量合并失败，请重试。"),
  });

  const items = scanQuery.data?.items ?? [];
  const toggleRow = (fingerprint: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) {
        next.add(fingerprint);
      } else {
        next.delete(fingerprint);
      }
      return next;
    });
  };
  const toggleEvidence = (fingerprint: string) => {
    setEvidenceExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(fingerprint)) {
        next.delete(fingerprint);
      } else {
        next.add(fingerprint);
      }
      return next;
    });
  };

  const selectedCandidates = useMemo(
    () => items.filter((item) => selected.has(item.fingerprint) && !item.ambiguous),
    [items, selected],
  );

  const busy = acceptMutation.isPending || rejectMutation.isPending;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="去重候选"
      width={720}
      destroyOnHidden
      extra={
        <Tooltip title="重新扫描" trigger={["hover", "focus"]}>
          <Button
            type="text"
            size="small"
            aria-label="重新扫描"
            icon={<RefreshCw aria-hidden="true" />}
            loading={scanQuery.isFetching}
            onClick={() => void scanQuery.refetch()}
            data-testid="btn-refresh-dedupe"
          />
        </Tooltip>
      }
    >
      <div className="space-y-3" data-testid="dedupe-drawer">
        {scanQuery.isLoading ? (
          <div className="flex justify-center py-12">
            <Spin />
          </div>
        ) : scanQuery.isError ? (
          <QueryErrorState
            error={scanQuery.error}
            onRetry={() => void scanQuery.refetch()}
            compact
            testId="dedupe-scan-error"
          />
        ) : items.length === 0 ? (
          <Empty description="暂无待处理的去重候选" data-testid="dedupe-empty" />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Typography.Text type="secondary">
                共 {scanQuery.data?.total ?? 0} 条候选，其中需逐条裁决{" "}
                {scanQuery.data?.ambiguous_count ?? 0} 条
              </Typography.Text>
              <div className="flex items-center gap-2">
                <Typography.Text type="secondary">已选 {selected.size}</Typography.Text>
                <Button
                  type="primary"
                  size="small"
                  disabled={selectedCandidates.length === 0}
                  loading={batchMutation.isPending}
                  onClick={() => batchMutation.mutate(selectedCandidates)}
                  data-testid="btn-batch-merge-dedupe"
                >
                  批量合并
                </Button>
              </div>
            </div>

            {items.map((candidate) => {
              const queued = queuedFingerprints.has(candidate.fingerprint);
              const expanded = evidenceExpanded.has(candidate.fingerprint);
              const evidenceItems = [
                ...candidate.left_ref.evidence_preview,
                ...candidate.right_ref.evidence_preview,
              ];
              const mergeLocked = candidate.ambiguous && !expanded;
              return (
                <div
                  key={candidate.fingerprint}
                  data-testid="dedupe-candidate-row"
                  className="space-y-2 rounded-lg p-3"
                  style={{ border: `1px solid ${token.colorBorderSecondary}` }}
                >
                  <div className="flex items-center gap-2">
                    <Typography.Text type="secondary">
                      {MATCH_REASON_LABELS[candidate.match_reason]}
                    </Typography.Text>
                    <Progress
                      percent={Math.round(candidate.score * 100)}
                      size="small"
                      className="mb-0! min-w-0 flex-1"
                      data-testid={`dedupe-score-${candidate.fingerprint}`}
                    />
                  </div>
                  <div className="flex items-start gap-2">
                    <Checkbox
                      checked={selected.has(candidate.fingerprint)}
                      disabled={candidate.ambiguous}
                      onChange={(e) => toggleRow(candidate.fingerprint, e.target.checked)}
                      aria-label={`选择候选：${candidate.left_ref.name}`}
                      data-testid={`checkbox-candidate-${candidate.fingerprint}`}
                    />
                    <div className="flex min-w-0 flex-1 items-start gap-2">
                      <DedupeRefBlock ref={candidate.left_ref} />
                      <ArrowLeftRight
                        aria-hidden="true"
                        className="mt-4 shrink-0"
                        style={{ color: token.colorTextQuaternary }}
                      />
                      <DedupeRefBlock ref={candidate.right_ref} />
                    </div>
                  </div>
                  {candidate.ambiguous ? (
                    <DedupeAmbiguityNotice reasons={candidate.ambiguity_reasons} />
                  ) : null}
                  {evidenceItems.length > 0 || candidate.ambiguous ? (
                    <div className="space-y-1.5">
                      <Button
                        type="link"
                        size="small"
                        className="h-auto p-0"
                        icon={
                          expanded ? (
                            <ChevronUp aria-hidden="true" />
                          ) : (
                            <ChevronDown aria-hidden="true" />
                          )
                        }
                        iconPlacement="end"
                        onClick={() => toggleEvidence(candidate.fingerprint)}
                        data-testid={`btn-toggle-evidence-${candidate.fingerprint}`}
                      >
                        证据来源
                      </Button>
                      {expanded ? (
                        <div
                          className="space-y-1.5 rounded-lg p-2.5"
                          style={{ background: token.colorBgLayout }}
                        >
                          {evidenceItems.length === 0 ? (
                            <Typography.Text type="secondary">暂无原文证据摘录</Typography.Text>
                          ) : (
                            evidenceItems.map((ev) => (
                              <div key={`${ev.document_id}|${ev.locator}`} className="space-y-0.5">
                                <Typography.Text className="micro">
                                  {ev.relative_path || "受保护来源"}
                                </Typography.Text>
                                <Typography.Text type="secondary" className="micro">
                                  {ev.locator}
                                </Typography.Text>
                                <Typography.Paragraph className="mb-0!" type="secondary">
                                  {ev.excerpt}
                                </Typography.Paragraph>
                              </div>
                            ))
                          )}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="flex items-center justify-end gap-1.5">
                    {queued ? (
                      <span className="mr-auto flex items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ background: token.colorWarning }}
                        />
                        <Typography.Text type="secondary">已转维护者审批</Typography.Text>
                      </span>
                    ) : null}
                    {/* v3.1 M25（ADR-104 / VAL-15）：合并前沿多跳影响预览入口。
                        仅双端均为已确认概念时展示——pending 候选不在已确认图内，
                        预览必 404（终验裁决 #64 硬伤 1）。合并前沿无拟定关系类型，
                        relation_type 传 RELATED_TO 占位——服务端已确认边 BFS 与
                        重指清单均不消费该字段（零排除），仅为契约必填。 */}
                    {candidate.left_ref.ref_kind === "concept" &&
                    candidate.right_ref.ref_kind === "concept" ? (
                      <Button
                        type="text"
                        size="small"
                        disabled={busy}
                        onClick={() =>
                          setImpactTarget({
                            source_id: candidate.left_ref.ref_id,
                            source_name: candidate.left_ref.name,
                            target_id: candidate.right_ref.ref_id,
                            target_name: candidate.right_ref.name,
                            relation_type: "RELATED_TO",
                            // v3.2 #67：去重合并前沿 → 重指关系区块按合并语义呈现
                            entry: "merge",
                          })
                        }
                        data-testid={`btn-impact-preview-${candidate.fingerprint}`}
                      >
                        影响预览
                      </Button>
                    ) : null}
                    <Tooltip
                      title={
                        mergeLocked ? ambiguityNoticeText(candidate.ambiguity_reasons) : undefined
                      }
                      trigger={["hover", "focus"]}
                    >
                      <span className="inline-flex">
                        <Button
                          type="text"
                          size="small"
                          disabled={mergeLocked || busy}
                          loading={
                            acceptMutation.isPending && acceptMutation.variables === candidate
                          }
                          onClick={() => acceptMutation.mutate(candidate)}
                          data-testid={`btn-merge-candidate-${candidate.fingerprint}`}
                        >
                          合并为同一概念
                        </Button>
                      </span>
                    </Tooltip>
                    <Popconfirm
                      title="确认永久忽略该候选？"
                      description="忽略后该候选对不再出现在去重扫描中（写入裁决记录，不可恢复）。"
                      okText="确认忽略"
                      cancelText="取消"
                      okButtonProps={{ danger: true }}
                      onConfirm={() => rejectMutation.mutate(candidate)}
                    >
                      <Button
                        type="text"
                        size="small"
                        disabled={busy}
                        data-testid={`btn-ignore-candidate-${candidate.fingerprint}`}
                      >
                        忽略
                      </Button>
                    </Popconfirm>
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>

      <RelationImpactPreviewModal
        open={impactTarget !== null}
        onClose={() => setImpactTarget(null)}
        target={impactTarget}
      />
    </Drawer>
  );
}
