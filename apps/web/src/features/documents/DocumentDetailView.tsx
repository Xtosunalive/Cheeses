import { ObsidianFileActions, SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
import { SinglePageView } from "@/components/shell/SinglePageView";
import { Button } from "@/components/ui/Button";
import { ConceptStatusBadge, DocumentStatusBadge } from "@/components/ui/StatusBadge";
import { CertifiedConceptDetail } from "@/features/concepts/CertifiedConceptDetail";
import { PendingConceptDetail } from "@/features/concepts/PendingConceptDetail";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { formatLocatorLabel } from "@/lib/obsidian";
import { queryKeys } from "@/lib/query-keys";
import { CheckCircleOutlined, ExpandOutlined } from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Card, Drawer, Space, Spin } from "antd";
import { useEffect, useState } from "react";
import { WikilinkMarkdownPreview } from "./WikilinkMarkdownPreview";

type DocumentConceptDrawerTarget =
  | { kind: "pending"; pendingKey: string; name: string; lineNo: number | null }
  | { kind: "certified"; conceptId: string; name: string; lineNo: number | null };

function parseLocatorLine(locator?: string | null): number | null {
  if (!locator) return null;
  const match = /^L?(\d+)$/i.exec(locator.trim());
  if (!match?.[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export interface DocumentDetailViewProps {
  documentId: string;
  libraryName: string;
  onSelectDocument?: (documentId: string) => void;
  onOpenCertifiedConcept: (conceptId: string) => void;
  onOpenPendingConcept: (pendingKey: string) => void;
  onOpenInGraph: (conceptId: string) => void;
  onBackToOverview: () => void;
  onTitleResolved?: (relativePath: string) => void;
}

export function DocumentDetailView({
  documentId,
  libraryName,
  onSelectDocument,
  onOpenCertifiedConcept,
  onOpenPendingConcept,
  onOpenInGraph,
  onBackToOverview,
  onTitleResolved,
}: DocumentDetailViewProps) {
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  const [drawerTarget, setDrawerTarget] = useState<DocumentConceptDrawerTarget | null>(null);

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
    onSuccess: async (_data, rejectedPendingKey) => {
      setActionError(null);
      setDrawerTarget((prev) =>
        prev?.kind === "pending" && prev.pendingKey === rejectedPendingKey ? null : prev,
      );
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      setActionError(err instanceof ApiClientError ? err.message : "忽略失败，请重试。");
    },
  });

  if (detailQuery.isLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spin description="正在加载文档内容..." />
      </div>
    );
  }

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <Card className="max-w-[420px] w-full text-center">
          <div className="space-y-3">
            <p className="t-13 text-[var(--text-primary)]">该文档不存在或已被自动移出文档库。</p>
            <Button variant="secondary" size="sm" onClick={onBackToOverview}>
              返回文档总览
            </Button>
          </div>
        </Card>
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
    <div className="relative flex h-full w-full min-h-0 flex-1 overflow-hidden">
      <SinglePageView
        rightInsetPx={drawerTarget ? 220 : 0}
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
                    {sortedMentionedConcepts.map((item, idx) => {
                      const isActive =
                        (item.kind === "pending" &&
                          drawerTarget?.kind === "pending" &&
                          drawerTarget.pendingKey === item.pending_key) ||
                        (item.kind === "certified" &&
                          drawerTarget?.kind === "certified" &&
                          drawerTarget.conceptId === item.id);
                      const lineNo = parseLocatorLine(item.locator);

                      return (
                        <div
                          key={`${item.kind}-${item.id ?? item.pending_key ?? item.name}-${idx}`}
                          className="rounded-[6px] border-hairline bg-[var(--surface-elevated)] px-2.5 py-2 space-y-1.5 transition-colors"
                          style={
                            isActive
                              ? {
                                  borderColor: "var(--indigo-8)",
                                  backgroundColor: "var(--indigo-2)",
                                }
                              : undefined
                          }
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
                                  onClick={() =>
                                    setDrawerTarget({
                                      kind: "certified",
                                      conceptId: item.id!,
                                      name: item.name,
                                      lineNo,
                                    })
                                  }
                                  data-testid="btn-view-mentioned-concept"
                                >
                                  编辑
                                </Button>
                              ) : item.kind === "pending" && item.pending_key ? (
                                <>
                                  <Button
                                    variant="primary"
                                    size="sm"
                                    onClick={() =>
                                      setDrawerTarget({
                                        kind: "pending",
                                        pendingKey: item.pending_key!,
                                        name: item.name,
                                        lineNo,
                                      })
                                    }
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
                      );
                    })}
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
            <Alert
              type="warning"
              showIcon
              title="检测到原文有改动，核对无误后可更新基线。"
              data-testid="document-drifted-banner"
              action={
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => acknowledgeMutation.mutate()}
                  disabled={acknowledgeMutation.isPending}
                  data-testid="btn-acknowledge-document"
                >
                  <CheckCircleOutlined />
                  <span>{acknowledgeMutation.isPending ? "更新中..." : "已核对，更新基线"}</span>
                </Button>
              }
            />
          ) : null}

          {actionError ? (
            <Alert
              type="error"
              showIcon
              closable
              title={actionError}
              onClose={() => setActionError(null)}
            />
          ) : null}

          <div className="pb-2 border-b-hairline space-y-1">
            <h1 className="t-16 font-semibold text-[var(--text-primary)]">{doc.title}</h1>
            <p className="t-12 font-mono text-[var(--text-muted)]">{doc.relative_path}</p>
          </div>

          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h2 className="t-13 font-semibold text-[var(--text-primary)]">原文只读预览</h2>
              <span className="t-12 text-[var(--text-muted)]">
                {drawerTarget?.lineNo
                  ? `已定位第 ${drawerTarget.lineNo} 行，可直接对照右侧抽屉润色`
                  : "已高亮正文双链"}
              </span>
            </div>
            <WikilinkMarkdownPreview
              content={content_markdown}
              highlightedLine={drawerTarget?.lineNo ?? null}
            />
          </section>
        </div>
      </SinglePageView>

      <Drawer
        open={Boolean(drawerTarget)}
        onClose={() => setDrawerTarget(null)}
        getContainer={false}
        placement="right"
        mask={false}
        size={480}
        destroyOnHidden
        rootStyle={{ position: "absolute" }}
        title={
          drawerTarget ? (
            <Space size={8} className="min-w-0">
              <span className="truncate font-semibold">{drawerTarget.name}</span>
              <ConceptStatusBadge
                certification={drawerTarget.kind === "certified" ? "certified" : "pending"}
                formatStatus="valid"
              />
            </Space>
          ) : null
        }
        extra={
          drawerTarget ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                const current = drawerTarget;
                setDrawerTarget(null);
                if (current.kind === "certified") {
                  onOpenCertifiedConcept(current.conceptId);
                } else {
                  onOpenPendingConcept(current.pendingKey);
                }
              }}
              data-testid="btn-drawer-open-full-concept"
            >
              <ExpandOutlined />
              <span>全屏打开概念页</span>
            </Button>
          ) : null
        }
        styles={{
          body: { padding: 16 },
        }}
      >
        <div data-testid="doc-concept-drawer">
          {drawerTarget?.kind === "pending" ? (
            <PendingConceptDetail
              mode="drawer"
              pendingKey={drawerTarget.pendingKey}
              onConfirmed={(conceptId) => {
                setDrawerTarget((prev) =>
                  prev
                    ? { kind: "certified", conceptId, name: prev.name, lineNo: prev.lineNo }
                    : null,
                );
              }}
              onRejected={() => setDrawerTarget(null)}
              onOpenDocument={(targetDocId) => {
                if (targetDocId === documentId) {
                  setDrawerTarget(null);
                } else {
                  onSelectDocument?.(targetDocId);
                }
              }}
            />
          ) : drawerTarget?.kind === "certified" ? (
            <CertifiedConceptDetail
              mode="drawer"
              conceptId={drawerTarget.conceptId}
              libraryName={libraryName}
              onOpenConcept={(peerConceptId) => {
                setDrawerTarget({
                  kind: "certified",
                  conceptId: peerConceptId,
                  name: "概念详情",
                  lineNo: null,
                });
              }}
              onOpenDocument={(targetDocId) => {
                if (targetDocId === documentId) {
                  setDrawerTarget(null);
                } else {
                  onSelectDocument?.(targetDocId);
                }
              }}
              onOpenInGraph={(targetConceptId) => {
                setDrawerTarget(null);
                onOpenInGraph(targetConceptId);
              }}
              onBackToList={() => setDrawerTarget(null)}
              onTitleResolved={(resolvedName) => {
                setDrawerTarget((prev) =>
                  prev && prev.kind === "certified" && prev.name !== resolvedName
                    ? { ...prev, name: resolvedName }
                    : prev,
                );
              }}
            />
          ) : null}
        </div>
      </Drawer>
    </div>
  );
}
