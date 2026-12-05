import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { DocumentStatusBadge } from "@/components/shell/StatusBadge";
import { DetailSectionLabel } from "@/features/concepts";
import { toastDiscoveryResult } from "@/lib/ai-discovery";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { displayFileName } from "@/lib/file-name";
import { queryKeys } from "@/lib/query-keys";
import { getRecentDocIds } from "@/lib/recent-docs";
import { toast } from "@/lib/toast";
import type { DocumentDetailResponse, DocumentListItem } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Spin, Typography, theme } from "antd";
import { CheckCircle2, RefreshCw, Sparkles } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";
import { AiConsentModal } from "./AiConsentModal";

export interface DocumentsInboxOverviewProps {
  /** 活跃 items（已剔除黑名单/已排除目录，随目录选中态过滤）。 */
  items: DocumentListItem[];
  total: number;
  isLoading: boolean;
  onSelectDocument: (documentId: string) => void;
}

interface InboxTask {
  doc: DocumentListItem;
  kind: "drifted" | "unextracted";
}

function parentDirOf(relativePath: string): string | null {
  return relativePath.split("/").slice(0, -1).join("/") || null;
}

/** 正文首两行非空非标题行（方案 B「最近阅读」卡摘要；无缓存时不伪造）。 */
function firstSnippetLines(contentMarkdown: string): string {
  return contentMarkdown
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .slice(0, 2)
    .join(" ");
}

/**
 * 文档库总览态「收件箱」（v1.4 方案 B，ADR-079 / 契约 07 §三.10）：替代原静态汇总表——
 * 只放需要采取行动的信息：极简三指标条（已索引 / 待处理变动 / 未提炼概念文档，
 * 全部取自 `GET /api/documents/tree` 现成数值）+ 待处理队列（漂移行「同步」= 更新基线、
 * 空白文档行「AI 发现」= 按需发现并复用单次确认窗）+ 最近阅读（会话内存 3–4 篇快捷入口）。
 */
export function DocumentsInboxOverview({
  items,
  total,
  isLoading,
  onSelectDocument,
}: DocumentsInboxOverviewProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const drifted = items.filter((doc) => doc.status === "drifted");
  const unextracted = items.filter((doc) => doc.concepts_count === 0 && doc.status !== "drifted");
  const queue: InboxTask[] = [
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
      toast.error(err instanceof Error ? err.message : "AI 发现失败，请重试。");
    },
  });

  /** 镜像 useDocumentDetailActions.allowScopeMutation：增量追加白名单后自动触发发现。 */
  const allowScopeMutation = useMutation({
    mutationFn: async (target: { id: string; dirPrefix: string | null }) => {
      const current = await apiClient.getAccessPolicy();
      if (target.dirPrefix) {
        const existing = current.access_policy.ai_processing.allowed_dir_prefixes;
        if (!existing.includes(target.dirPrefix)) {
          await apiClient.updateAccessPolicy({
            ai_processing: { allowed_dir_prefixes: [...existing, target.dirPrefix] },
          });
        }
      } else {
        const existing = current.access_policy.ai_processing.allowed_doc_ids;
        if (!existing.includes(target.id)) {
          await apiClient.updateAccessPolicy({
            ai_processing: { allowed_doc_ids: [...existing, target.id] },
          });
        }
      }
    },
    onSuccess: async (_data, target) => {
      setConsentDocId(null);
      await queryClient.invalidateQueries({ queryKey: queryKeys.accessPolicy });
      await queryClient.invalidateQueries({ queryKey: ["documents-tree"] });
      await queryClient.invalidateQueries({ queryKey: queryKeys.aiStatus });
      discoverMutation.mutate({ id: target.id });
    },
    onError: (err) => {
      setConsentDocId(null);
      toast.error(err instanceof ApiClientError ? err.message : "更新允许范围失败，请重试。");
    },
  });

  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center" data-testid="documents-inbox">
        <Spin />
      </div>
    );
  }

  const metrics: Array<{ label: string; value: number; warning?: boolean }> = [
    { label: "已索引文档", value: total },
    { label: "待处理变动", value: drifted.length, warning: drifted.length > 0 },
    { label: "未提炼概念文档", value: unextracted.length },
  ];

  return (
    <div
      className="h-full overflow-y-auto"
      style={{ background: token.colorBgContainer }}
      data-testid="documents-inbox"
    >
      <div className="mx-auto w-full max-w-[960px] px-6 py-6">
        <SemanticPageTitle title="文档库" />
        {/* 用户裁决（2026-12-06）：可见标题与操作说明属使用说明书，高级工具不写在主界面——
        页名唯一由导航 + 面包屑承担，读屏 h1 由 SemanticPageTitle 保留 */}

        {/* 极简三指标条（方案 B）：上下发丝线 + 24px tabular-nums 大数字 + 竖分隔 */}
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
              <div className="text-xs" style={{ color: token.colorTextTertiary }}>
                {metric.label}
              </div>
              <Typography.Title
                level={3}
                className="m-0 mt-1 tabular-nums"
                style={{ color: metric.warning ? token.colorWarning : token.colorText }}
              >
                {metric.value}
              </Typography.Title>
            </div>
          ))}
        </div>

        <div className="mt-8 space-y-10 pb-10">
          <section className="space-y-2.5">
            <DetailSectionLabel
              label="待处理队列"
              meta={queue.length > 0 ? String(queue.length) : undefined}
            />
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
                <p className="m-0 text-xs" style={{ color: token.colorTextTertiary }}>
                  在 Obsidian 中修改或新增笔记后，待处理项会自动出现在这里
                </p>
              </div>
            ) : (
              <div
                className="overflow-hidden rounded-[10px]"
                style={{ border: `1px solid ${token.colorBorderSecondary}` }}
              >
                {queue.map((task, index) => {
                  const isDrifted = task.kind === "drifted";
                  const actionPending = isDrifted
                    ? acknowledgeMutation.isPending && acknowledgeMutation.variables === task.doc.id
                    : discoverMutation.isPending && discoverMutation.variables?.id === task.doc.id;
                  return (
                    <div
                      key={task.doc.id}
                      // biome-ignore lint/a11y/useSemanticElements: 行整面可点击且内嵌行动按钮，语义 button 嵌套交互元素不合法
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
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="min-w-0">
                          <div className="truncate font-medium" style={{ color: token.colorText }}>
                            {displayFileName(task.doc.title)}
                          </div>
                          <div
                            className="truncate text-xs"
                            style={{ color: token.colorTextTertiary }}
                          >
                            {displayFileName(task.doc.relative_path)} ·{" "}
                            {isDrifted ? "原文有改动，待重新同步" : "尚未提炼出任何概念"}
                          </div>
                        </div>
                      </div>
                      <Button
                        size="small"
                        icon={
                          isDrifted ? (
                            <RefreshCw aria-hidden="true" />
                          ) : (
                            <Sparkles aria-hidden="true" />
                          )
                        }
                        loading={actionPending}
                        onClick={(event) => {
                          event.stopPropagation();
                          if (isDrifted) {
                            acknowledgeMutation.mutate(task.doc.id);
                          } else {
                            discoverMutation.mutate({ id: task.doc.id });
                          }
                        }}
                        data-testid={`inbox-action-${task.kind}-${task.doc.id}`}
                      >
                        {isDrifted ? "同步" : "AI 发现"}
                      </Button>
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
                  <RecentDocCard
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
          dirPrefix={consentDoc ? parentDirOf(consentDoc.relative_path) : null}
          confirming={discoverMutation.isPending && discoverMutation.variables?.id === consentDocId}
          allowingScope={
            allowScopeMutation.isPending && allowScopeMutation.variables?.id === consentDocId
          }
          onConsentOnce={() => {
            if (consentDocId) discoverMutation.mutate({ id: consentDocId, oneTimeConsent: true });
          }}
          onAllowScope={() => {
            if (consentDocId) {
              allowScopeMutation.mutate({
                id: consentDocId,
                dirPrefix: consentDoc ? parentDirOf(consentDoc.relative_path) : null,
              });
            }
          }}
          onCancel={() => setConsentDocId(null)}
        />
      </div>
    </div>
  );
}

/** 「最近阅读」快捷卡：标题 + 路径 + 同步态 + 正文前两行摘要 + 关联概念胶囊（ADR-079）。 */
function RecentDocCard({
  documentId,
  items,
  onSelectDocument,
}: {
  documentId: string;
  items: DocumentListItem[];
  onSelectDocument: (documentId: string) => void;
}) {
  const { token } = theme.useToken();
  const [hovered, setHovered] = useState(false);
  const detailQuery = useQuery({
    queryKey: queryKeys.documentDetail(documentId),
    queryFn: () => apiClient.getDocumentDetail(documentId),
  });
  const item = items.find((doc) => doc.id === documentId);
  if (!item) return null;
  const snippet = detailQuery.data ? firstSnippetLines(detailQuery.data.content_markdown) : "";
  const pills = (detailQuery.data?.mentioned_concepts ?? []).slice(0, 4);

  return (
    <div
      // biome-ignore lint/a11y/useSemanticElements: 卡整面可点击跳详情，语义 button 嵌套胶囊/徽标等非交互内容不受限但保持行一致语义
      role="button"
      tabIndex={0}
      onClick={() => onSelectDocument(documentId)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelectDocument(documentId);
        }
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={() => setHovered(false)}
      className="cursor-pointer rounded-[10px] p-4 transition-colors"
      // ADR-081：零边框，悬停/聚焦浅灰底（用户裁决）
      style={{ background: hovered ? token.colorFillQuaternary : undefined }}
      data-testid="recent-doc-card"
      data-doc-path={item.relative_path}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-medium" style={{ color: token.colorText }}>
          {displayFileName(item.title)}
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {/* 路径降为行尾淡灰 12px（用户裁决） */}
          <span className="truncate font-mono text-xs" style={{ color: token.colorTextTertiary }}>
            {displayFileName(item.relative_path)}
          </span>
          <DocumentStatusBadge status={item.status} />
        </span>
      </div>
      {snippet ? (
        <p
          className="m-0 mt-2 line-clamp-2 text-xs leading-relaxed"
          style={{ color: token.colorTextTertiary }}
        >
          {snippet}
        </p>
      ) : null}
      {pills.length > 0 ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {pills.map((concept) => {
            const pillKey = concept.kind === "certified" ? concept.id : concept.pending_key;
            return (
              <span
                key={pillKey ?? concept.name}
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs"
                style={{
                  background: token.colorFillQuaternary,
                  color: token.colorTextSecondary,
                }}
              >
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 rounded-full"
                  style={{
                    background:
                      concept.kind === "certified" ? token.colorSuccess : token.colorWarning,
                  }}
                />
                {concept.name}
              </span>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
