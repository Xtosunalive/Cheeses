import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { DetailSectionLabel } from "@/features/glossary";
import {
  isCachedSlotDisabled,
  isModelNotConfiguredError,
  notifyModelNotConfigured,
  toastDiscoveryResult,
} from "@/lib/ai-discovery";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { displayFileName } from "@/lib/file-name";
import { queryKeys } from "@/lib/query-keys";
import { getRecentDocIds } from "@/lib/recent-docs";
import { toast } from "@/lib/toast";
import type { DocumentDetailResponse, DocumentListItem } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Spin, Typography, theme } from "antd";
import { CheckCircle2 } from "lucide-react";
import { useState } from "react";
import { AiConsentModal } from "./AiConsentModal";
import { InboxRecentDocCard } from "./InboxRecentDocCard";
import { useBatchDiscoveryJob } from "./useBatchDiscoveryJob";

export interface DocumentsInboxOverviewProps {
  /** 活跃 items（已剔除黑名单/已排除目录，随目录选中态过滤）。 */
  items: DocumentListItem[];
  total: number;
  isLoading: boolean;
  onSelectDocument: (documentId: string) => void;
}

interface InboxTask {
  doc: DocumentListItem;
  kind: "discovery_failed" | "drifted" | "unextracted";
}

/**
 * 文档库总览态「收件箱」（v1.4 ADR-079 + v3.0 M22 方案 1B 统一「AI 发现」工作现场）：
 * - 三指标条（已索引 / 待处理变动 / 未提炼概念文档）；
 * - 待处理队列区头右上为统一批量「AI 发现」主按钮（运行中轻量显示 `发现中 X/Y`）；
 * - 队列内失败文档置顶（6px 红点 + 简明原因 +「重试发现」），下方紧接「原文有改动 / 同步」
 *   与「尚未提炼概念 / AI 发现」；无失败时保持原貌安静如鸡。
 */
export function DocumentsInboxOverview({
  items,
  total,
  isLoading,
  onSelectDocument,
}: DocumentsInboxOverviewProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const batchJob = useBatchDiscoveryJob();

  const discoveryFailed = items.filter((doc) => Boolean(doc.discovery_error));
  const drifted = items.filter((doc) => !doc.discovery_error && doc.status === "drifted");
  const unextracted = items.filter(
    (doc) => !doc.discovery_error && doc.concepts_count === 0 && doc.status !== "drifted",
  );
  const queue: InboxTask[] = [
    ...discoveryFailed.map((doc) => ({ doc, kind: "discovery_failed" as const })),
    ...drifted.map((doc) => ({ doc, kind: "drifted" as const })),
    ...unextracted.map((doc) => ({ doc, kind: "unextracted" as const })),
  ];
  const recentIds = getRecentDocIds();
  const [consentDocId, setConsentDocId] = useState<string | null>(null);
  const consentDoc = consentDocId ? (items.find((doc) => doc.id === consentDocId) ?? null) : null;

  const acknowledgeMutation = useMutation({
    mutationFn: (documentId: string) => apiClient.acknowledgeDocument(documentId),
    onSuccess: async () => {
      toast.success("已核对原文改动，基线已更新");
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "同步失败，请重试。");
    },
  });

  const discoverMutation = useMutation({
    mutationFn: (task: { id: string; oneTimeConsent?: boolean }) =>
      apiClient.runAiDiscovery({
        scope: "document",
        document_id: task.id,
        ...(task.oneTimeConsent ? { one_time_consent: true } : {}),
      }),
    onSuccess: async (result) => {
      setConsentDocId(null);
      toastDiscoveryResult(result);
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      const isConsentError =
        err instanceof ApiClientError && err.status === 403 && err.code === "AI_CONSENT_REQUIRED";
      const docId = discoverMutation.variables?.id;
      const decision =
        (docId
          ? queryClient.getQueryData<DocumentDetailResponse>(queryKeys.documentDetail(docId))
          : undefined
        )?.ai_policy_decision.decision ?? "confirm";
      if (isConsentError && decision !== "deny" && docId) {
        setConsentDocId(docId);
        return;
      }
      if (isModelNotConfiguredError(err)) {
        notifyModelNotConfigured("discovery");
        return;
      }
      toast.error(err instanceof Error ? err.message : "AI 发现失败，请重试。");
    },
  });

  const triggerInboxDiscover = (task: { id: string; oneTimeConsent?: boolean }) => {
    if (isCachedSlotDisabled(queryClient, "discovery")) {
      notifyModelNotConfigured("discovery");
      return;
    }
    discoverMutation.mutate(task);
  };

  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center" data-testid="documents-inbox">
        <Spin />
      </div>
    );
  }

  const metrics: Array<{
    label: string;
    value: number;
    tone?: "warning" | "error";
  }> = [
    { label: "已索引文档", value: total },
    {
      label: "待处理变动",
      value: drifted.length + discoveryFailed.length,
      tone: discoveryFailed.length > 0 ? "error" : drifted.length > 0 ? "warning" : undefined,
    },
    { label: "未提炼概念文档", value: unextracted.length },
  ];

  const hasBatchTarget = discoveryFailed.length + unextracted.length + drifted.length > 0;

  return (
    <div
      className="h-full overflow-y-auto"
      style={{ background: token.colorBgContainer }}
      data-testid="documents-inbox"
    >
      <div className="mx-auto w-full max-w-[960px] px-6 py-6">
        <SemanticPageTitle title="文档库" />

        <div
          className="grid grid-cols-3 py-4"
          style={{
            borderTop: `1px solid ${token.colorBorderSecondary}`,
            borderBottom: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          {metrics.map((metric, index) => (
            <div
              key={metric.label}
              className={index > 0 ? "pl-5" : undefined}
              style={
                index > 0 ? { borderLeft: `1px solid ${token.colorBorderSecondary}` } : undefined
              }
            >
              <div className="micro" style={{ color: token.colorTextTertiary }}>
                {metric.label}
              </div>
              <Typography.Title
                level={3}
                className="m-0 mt-1 tabular-nums"
                style={{
                  color:
                    metric.tone === "warning"
                      ? token.colorWarning
                      : metric.tone === "error"
                        ? token.colorErrorText
                        : token.colorText,
                }}
              >
                {metric.value}
              </Typography.Title>
            </div>
          ))}
        </div>

        <div className="mt-8 space-y-10 pb-10">
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <DetailSectionLabel
                label="待处理队列"
                meta={queue.length > 0 ? String(queue.length) : undefined}
              />
              {total > 0 ? (
                <Button
                  type={hasBatchTarget ? "primary" : "default"}
                  size="small"
                  loading={batchJob.isRunning}
                  onClick={batchJob.startBatchDiscovery}
                  data-testid="btn-batch-ai-discovery"
                >
                  {batchJob.buttonLabel}
                </Button>
              ) : null}
            </div>

            {queue.length === 0 ? (
              <div
                className="flex flex-col items-center gap-2 rounded-[10px] px-6 py-10 text-center"
                style={{
                  background: token.colorBgLayout,
                  border: `1px solid ${token.colorBorderSecondary}`,
                }}
                data-testid="inbox-empty"
              >
                <span
                  className="flex h-9 w-9 items-center justify-center rounded-full"
                  style={{ background: token.colorSuccessBg, color: token.colorSuccess }}
                >
                  <CheckCircle2 aria-hidden="true" />
                </span>
                <div className="font-medium" style={{ color: token.colorText }}>
                  所有文档已同步并完成概念提炼
                </div>
                <p className="m-0 micro" style={{ color: token.colorTextTertiary }}>
                  在 Obsidian 中修改或新增笔记后，待处理项会自动出现在这里
                </p>
              </div>
            ) : (
              <div
                className="overflow-hidden rounded-[10px]"
                style={{ border: `1px solid ${token.colorBorderSecondary}` }}
              >
                {queue.map((task, index) => {
                  const isFailed = task.kind === "discovery_failed";
                  const isDrifted = task.kind === "drifted";
                  const actionPending = isDrifted
                    ? acknowledgeMutation.isPending && acknowledgeMutation.variables === task.doc.id
                    : discoverMutation.isPending && discoverMutation.variables?.id === task.doc.id;
                  return (
                    <div
                      key={task.doc.id}
                      // biome-ignore lint/a11y/useSemanticElements: 行整面可点击且内嵌行动按钮
                      role="button"
                      tabIndex={0}
                      onClick={() => onSelectDocument(task.doc.id)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          onSelectDocument(task.doc.id);
                        }
                      }}
                      className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3"
                      style={{
                        borderTop:
                          index > 0 ? `1px solid ${token.colorBorderSecondary}` : undefined,
                      }}
                      data-testid="inbox-row"
                      data-doc-path={task.doc.relative_path}
                      data-inbox-kind={task.kind}
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex min-w-0 items-center gap-2">
                          {isFailed ? (
                            <span
                              aria-hidden="true"
                              className="h-1.5 w-1.5 shrink-0 rounded-full"
                              style={{ backgroundColor: token.colorError }}
                            />
                          ) : null}
                          <div className="truncate font-medium" style={{ color: token.colorText }}>
                            {displayFileName(task.doc.title)}
                          </div>
                        </div>
                        <div
                          className="micro flex flex-wrap items-center gap-x-3 gap-y-0.5"
                          style={{ color: token.colorTextTertiary }}
                        >
                          <span className="truncate font-mono">
                            {displayFileName(task.doc.relative_path)}
                          </span>
                          <span style={{ color: isFailed ? token.colorTextSecondary : undefined }}>
                            {isFailed
                              ? `AI 发现失败：${task.doc.discovery_error}`
                              : isDrifted
                                ? "原文有改动，待重新同步"
                                : "尚未提炼出任何概念"}
                          </span>
                        </div>
                      </div>
                      {isFailed ? (
                        <Button
                          size="small"
                          loading={actionPending}
                          onClick={(event) => {
                            event.stopPropagation();
                            triggerInboxDiscover({ id: task.doc.id });
                          }}
                          data-testid={`inbox-action-${task.kind}-${task.doc.id}`}
                        >
                          重试发现
                        </Button>
                      ) : (
                        <Button
                          size="small"
                          loading={actionPending}
                          onClick={(event) => {
                            event.stopPropagation();
                            if (isDrifted) {
                              acknowledgeMutation.mutate(task.doc.id);
                            } else {
                              triggerInboxDiscover({ id: task.doc.id });
                            }
                          }}
                          data-testid={`inbox-action-${task.kind}-${task.doc.id}`}
                        >
                          {isDrifted ? "同步" : "AI 发现"}
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {recentIds.length > 0 ? (
            <section className="space-y-2.5">
              <DetailSectionLabel label="最近阅读" />
              <div className="space-y-3">
                {recentIds.map((id) => (
                  <InboxRecentDocCard
                    key={id}
                    documentId={id}
                    items={items}
                    onSelectDocument={onSelectDocument}
                  />
                ))}
              </div>
            </section>
          ) : null}
        </div>

        <AiConsentModal
          open={consentDoc !== null}
          confirming={discoverMutation.isPending && discoverMutation.variables?.id === consentDocId}
          onConsentOnce={() => {
            if (consentDocId) triggerInboxDiscover({ id: consentDocId, oneTimeConsent: true });
          }}
          onCancel={() => setConsentDocId(null)}
        />
      </div>
    </div>
  );
}
