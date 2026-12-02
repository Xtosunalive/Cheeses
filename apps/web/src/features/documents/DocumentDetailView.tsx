import { ObsidianFileActions, SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
import { SinglePageView } from "@/components/shell/SinglePageView";
import { Button } from "@/components/ui/Button";
import { ConceptStatusBadge, DocumentStatusBadge } from "@/components/ui/StatusBadge";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { formatLocatorLabel } from "@/lib/obsidian";
import { queryKeys } from "@/lib/query-keys";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, CheckCircle2 } from "lucide-react";
import { useEffect, useState } from "react";
import { WikilinkMarkdownPreview } from "./WikilinkMarkdownPreview";

export interface DocumentDetailViewProps {
  documentId: string;
  libraryName: string;
  onOpenCertifiedConcept: (conceptId: string) => void;
  onOpenPendingConcept: (pendingKey: string) => void;
  onBackToOverview: () => void;
  onTitleResolved?: (relativePath: string) => void;
}

export function DocumentDetailView({
  documentId,
  libraryName,
  onOpenCertifiedConcept,
  onOpenPendingConcept,
  onBackToOverview,
  onTitleResolved,
}: DocumentDetailViewProps) {
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);

  const detailQuery = useQuery({
    queryKey: queryKeys.documentDetail(documentId),
    queryFn: () => apiClient.getDocumentDetail(documentId),
  });

  useEffect(() => {
    if (detailQuery.data?.document.relative_path) {
      onTitleResolved?.(detailQuery.data.document.relative_path);
    }
  }, [detailQuery.data?.document.relative_path, onTitleResolved]);

  const acknowledgeMutation = useMutation({
    mutationFn: () => apiClient.acknowledgeDocument(documentId),
    onSuccess: async () => {
      setActionError(null);
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      setActionError(err instanceof ApiClientError ? err.message : "更新基线失败，请重试。");
    },
  });

  const rejectMutation = useMutation({
    mutationFn: (pendingKey: string) => apiClient.rejectConcept({ pending_key: pendingKey }),
    onSuccess: async () => {
      setActionError(null);
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      setActionError(err instanceof ApiClientError ? err.message : "忽略失败，请重试。");
    },
  });

  if (detailQuery.isLoading) {
    return (
      <div className="flex h-full items-center justify-center t-13 text-[var(--text-muted)]">
        正在加载文档内容...
      </div>
    );
  }

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="rounded-[10px] border-hairline bg-[var(--surface-elevated)] p-5 text-center space-y-3 max-w-[420px]">
          <p className="t-13 text-[var(--text-primary)]">该文档不存在或已被自动移出文档库。</p>
          <Button variant="secondary" size="sm" onClick={onBackToOverview}>
            返回文档总览
          </Button>
        </div>
      </div>
    );
  }

  const { document: doc, content_markdown, mentioned_concepts } = detailQuery.data;

  // Sort pending concepts ahead of certified concepts so actions stay immediately visible in SidePanel
  const sortedMentionedConcepts = [...mentioned_concepts].sort((a, b) => {
    if (a.kind !== b.kind) {
      return a.kind === "pending" ? -1 : 1;
    }
    return 0;
  });

  return (
    <SinglePageView
      sidePanel={
        <SidePanel title="文档信息">
          <SidePanelSection title="同步状态">
            <DocumentStatusBadge status={doc.status} testId="doc-detail-status-badge" />
          </SidePanelSection>

          <SidePanelSection title={`本文概念（${sortedMentionedConcepts.length}）`}>
            <div data-testid="document-mentioned-concepts" className="space-y-2">
              {sortedMentionedConcepts.length === 0 ? (
                <div className="rounded-[6px] border-hairline bg-[var(--surface-elevated)] px-2.5 py-2 t-12 text-[var(--text-muted)]">
                  本文暂未发现关联或待确认概念
                </div>
              ) : (
                <div className="space-y-2">
                  {sortedMentionedConcepts.map((item, idx) => (
                    <div
                      key={`${item.kind}-${item.id ?? item.pending_key ?? item.name}-${idx}`}
                      className="rounded-[6px] border-hairline bg-[var(--surface-elevated)] px-2.5 py-2 space-y-1.5"
                      data-testid="mentioned-concept-row"
                      data-concept-name={item.name}
                      data-concept-kind={item.kind}
                    >
                      <div className="flex items-start justify-between gap-1.5">
                        <span className="t-13 font-medium text-[var(--text-primary)] break-words min-w-0">
                          {item.name}
                        </span>
                        <span className="shrink-0">
                          <ConceptStatusBadge
                            certification={item.kind === "certified" ? "certified" : "pending"}
                            formatStatus="valid"
                          />
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <span className="t-12 text-[var(--text-muted)]">
                          {formatLocatorLabel(item.locator)}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          {item.kind === "certified" && item.id ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => onOpenCertifiedConcept(item.id!)}
                              data-testid="btn-view-mentioned-concept"
                            >
                              查看
                            </Button>
                          ) : item.kind === "pending" && item.pending_key ? (
                            <>
                              <Button
                                variant="primary"
                                size="sm"
                                onClick={() => onOpenPendingConcept(item.pending_key!)}
                                data-testid="btn-confirm-mentioned-concept"
                              >
                                去确认
                              </Button>
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => rejectMutation.mutate(item.pending_key!)}
                                disabled={rejectMutation.isPending}
                                data-testid="btn-reject-mentioned-concept"
                              >
                                忽略
                              </Button>
                            </>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </SidePanelSection>

          <SidePanelSection title="本地路径">
            <ObsidianFileActions libraryName={libraryName} relativePath={doc.relative_path} />
          </SidePanelSection>
        </SidePanel>
      }
    >
      <div className="space-y-5" data-testid="document-detail-view">
        {doc.status === "drifted" ? (
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] px-4 py-3"
            style={{
              backgroundColor: "var(--amber-3)",
              borderWidth: "0.5px",
              borderStyle: "solid",
              borderColor: "var(--amber-6)",
            }}
            data-testid="document-drifted-banner"
          >
            <div className="flex items-center gap-2 t-13" style={{ color: "var(--amber-11)" }}>
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>检测到原文有改动，核对无误后可更新基线。</span>
            </div>
            <Button
              variant="primary"
              size="sm"
              onClick={() => acknowledgeMutation.mutate()}
              disabled={acknowledgeMutation.isPending}
              data-testid="btn-acknowledge-document"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>{acknowledgeMutation.isPending ? "更新中..." : "已核对，更新基线"}</span>
            </Button>
          </div>
        ) : null}

        {actionError ? (
          <div
            className="rounded-[6px] px-3 py-2 t-12"
            style={{
              backgroundColor: "var(--red-3)",
              borderWidth: "0.5px",
              borderStyle: "solid",
              borderColor: "var(--red-6)",
              color: "var(--red-11)",
            }}
          >
            {actionError}
          </div>
        ) : null}

        <div className="pb-2 border-b-hairline space-y-1">
          <h1 className="t-16 font-semibold text-[var(--text-primary)]">{doc.title}</h1>
          <p className="t-12 font-mono text-[var(--text-muted)]">{doc.relative_path}</p>
        </div>

        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="t-13 font-semibold text-[var(--text-primary)]">原文只读预览</h2>
            <span className="t-12 text-[var(--text-muted)]">已高亮正文双链</span>
          </div>
          <WikilinkMarkdownPreview content={content_markdown} />
        </section>
      </div>
    </SinglePageView>
  );
}
