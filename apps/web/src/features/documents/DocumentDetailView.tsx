import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { SidePanel } from "@/components/shell/SidePanel";
import { SinglePageView } from "@/components/shell/SinglePageView";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { ArrowLeftOutlined, CheckCircleOutlined } from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Tag, Tooltip, Typography, theme } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  DocumentConceptDrawerHost,
  type DocumentConceptDrawerTarget,
} from "./DocumentConceptDrawerHost";
import { DocumentDetailLoadError, DocumentDetailLoading } from "./DocumentDetailStates";
import { DocumentMentionedConceptsPanel } from "./DocumentMentionedConceptsPanel";
import type { ExistingConceptOption } from "./SelectionToolbar";
import { type PlainTextConceptTarget, WikilinkMarkdownPreview } from "./WikilinkMarkdownPreview";
import {
  computeDocCertifiedEntityById,
  computeEnrichedMentions,
  computeLineBindingMap,
  computePlainTextConcepts,
  computeTargetConceptMap,
} from "./document-mentions";
import { useLinkExistingConcept } from "./useLinkExistingConcept";

export interface DocumentDetailViewProps {
  documentId: string;
  initialLine?: number;
  fromConceptId?: string;
  fromConceptName?: string;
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
  initialLine,
  fromConceptId,
  fromConceptName,
  libraryName,
  onSelectDocument,
  onOpenCertifiedConcept,
  onOpenPendingConcept,
  onOpenInGraph,
  onBackToOverview,
  onTitleResolved,
}: DocumentDetailViewProps) {
  const queryClient = useQueryClient();
  const { token } = theme.useToken();
  const [actionError, setActionError] = useState<string | null>(null);
  const [activeEntityKey, setActiveEntityKey] = useState<string | null>(null);
  const [activeLineIndex, setActiveLineIndex] = useState(0);
  const [jumpLine, setJumpLine] = useState<number | null>(initialLine ?? null);
  const [drawerTarget, setDrawerTarget] = useState<DocumentConceptDrawerTarget | null>(null);
  const appliedInitialJumpRef = useRef<string>("");

  const detailQuery = useQuery({
    queryKey: queryKeys.documentDetail(documentId),
    queryFn: () => apiClient.getDocumentDetail(documentId),
  });

  const certifiedListQuery = useQuery({
    queryKey: queryKeys.concepts({ status: "certified" }),
    queryFn: () => apiClient.listConcepts({ status: "certified" }),
  });

  const { mutation: linkExistingMutation, linkExistingError } = useLinkExistingConcept(
    detailQuery.data?.document,
    (conceptId) => {
      setActiveEntityKey(`certified::${conceptId}`);
      setActiveLineIndex(0);
    },
  );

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
      const rejectedKey = `pending::${rejectedPendingKey}`;
      setActiveEntityKey((prev) => (prev === rejectedKey ? null : prev));
      setDrawerTarget((prev) =>
        prev?.kind === "pending" && prev.pendingKey === rejectedPendingKey ? null : prev,
      );
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      setActionError(err instanceof ApiClientError ? err.message : "忽略失败，请重试。");
    },
  });

  const mentionedConcepts = detailQuery.data?.mentioned_concepts ?? [];
  const sourceTags = detailQuery.data?.source_tags ?? [];
  const ambiguousWikilinks = detailQuery.data?.ambiguous_wikilinks ?? [];

  const enrichedMentions = useMemo(
    () => computeEnrichedMentions(mentionedConcepts),
    [mentionedConcepts],
  );
  const pendingMentions = useMemo(
    () => enrichedMentions.filter((e) => e.item.kind === "pending"),
    [enrichedMentions],
  );
  const certifiedMentions = useMemo(
    () => enrichedMentions.filter((e) => e.item.kind === "certified"),
    [enrichedMentions],
  );
  const targetConceptMap = useMemo(
    () => computeTargetConceptMap(enrichedMentions),
    [enrichedMentions],
  );
  const lineBindingByLine = useMemo(
    () => computeLineBindingMap(detailQuery.data?.line_bindings, enrichedMentions),
    [detailQuery.data?.line_bindings, enrichedMentions],
  );
  const plainTextConcepts = useMemo<PlainTextConceptTarget[]>(
    () => computePlainTextConcepts(enrichedMentions),
    [enrichedMentions],
  );
  const docCertifiedEntityById = useMemo(
    () => computeDocCertifiedEntityById(enrichedMentions),
    [enrichedMentions],
  );

  const existingConceptOptions = useMemo<ExistingConceptOption[]>(() => {
    return (certifiedListQuery.data?.items ?? [])
      .filter((item) => item.certification === "certified" && item.format_status === "valid")
      .map((item) => ({
        id: item.id,
        name: item.name,
        aliases: item.aliases,
        summary: item.summary,
        colorIndex: docCertifiedEntityById.get(item.id)?.colorIndex,
      }));
  }, [certifiedListQuery.data, docCertifiedEntityById]);

  // 4A：从概念详情直跳行号时，自动激活对应概念高亮并定位到目标行（无匹配概念则聚焦琥珀行）。
  useEffect(() => {
    const jumpKey = `${documentId}:${initialLine ?? ""}:${fromConceptId ?? ""}`;
    if (!detailQuery.data || appliedInitialJumpRef.current === jumpKey) return;
    appliedInitialJumpRef.current = jumpKey;

    setJumpLine(initialLine ?? null);
    if (fromConceptId) {
      const entityKey = `certified::${fromConceptId}`;
      const matched = enrichedMentions.find((e) => e.entityKey === entityKey);
      if (matched) {
        setActiveEntityKey(entityKey);
        const lineIdx = initialLine ? matched.lines.indexOf(initialLine) : -1;
        setActiveLineIndex(lineIdx >= 0 ? lineIdx : 0);
        return;
      }
    }
    if (initialLine) {
      setActiveEntityKey(null);
      setActiveLineIndex(0);
    }
  }, [documentId, initialLine, fromConceptId, detailQuery.data, enrichedMentions]);

  const activeEntry = useMemo(
    () => enrichedMentions.find((e) => e.entityKey === activeEntityKey) ?? null,
    [enrichedMentions, activeEntityKey],
  );

  const focusedLine = useMemo(() => {
    if (activeEntry && activeEntry.lines.length > 0) {
      const clampedIdx = Math.min(activeLineIndex, activeEntry.lines.length - 1);
      return activeEntry.lines[clampedIdx] ?? activeEntry.lines[0] ?? null;
    }
    if (drawerTarget?.lineNo) {
      return drawerTarget.lineNo;
    }
    return jumpLine;
  }, [activeEntry, activeLineIndex, drawerTarget, jumpLine]);

  const handleSelectConceptEntity = (entityKey: string, clickedLineNo?: number) => {
    const entry = enrichedMentions.find((e) => e.entityKey === entityKey);
    if (!entry) return;

    if (activeEntityKey === entityKey && clickedLineNo === undefined) {
      setActiveEntityKey(null);
      setActiveLineIndex(0);
      setJumpLine(null);
      return;
    }

    setActiveEntityKey(entityKey);
    if (clickedLineNo !== undefined) {
      const idx = entry.lines.indexOf(clickedLineNo);
      setActiveLineIndex(idx >= 0 ? idx : 0);
    } else {
      setActiveLineIndex(0);
    }
  };

  const openMentionEditDrawer = (target: DocumentConceptDrawerTarget) => {
    if (target.kind === "create") {
      setDrawerTarget(target);
      return;
    }
    setActiveEntityKey(target.entityKey);
    setActiveLineIndex(0);
    setDrawerTarget(target);
  };

  if (detailQuery.isLoading) {
    return <DocumentDetailLoading />;
  }

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <DocumentDetailLoadError
        error={detailQuery.error}
        onRetry={() => void detailQuery.refetch()}
        onBackToOverview={onBackToOverview}
      />
    );
  }

  const { document: doc, content_markdown } = detailQuery.data;

  return (
    <div className="relative flex h-full w-full min-h-0 flex-1 overflow-hidden">
      <SinglePageView
        rightInsetPx={drawerTarget ? 164 : 0}
        sidePanel={
          <SidePanel title="文档信息" widthClass="w-[316px]">
            <DocumentMentionedConceptsPanel
              status={doc.status}
              relativePath={doc.relative_path}
              libraryName={libraryName}
              sourceTags={sourceTags}
              enrichedMentions={enrichedMentions}
              pendingMentions={pendingMentions}
              certifiedMentions={certifiedMentions}
              activeEntityKey={activeEntityKey}
              activeLineIndex={activeLineIndex}
              docCertifiedEntityById={docCertifiedEntityById}
              onSelectConceptEntity={handleSelectConceptEntity}
              onClearHighlight={() => {
                setActiveEntityKey(null);
                setActiveLineIndex(0);
                setJumpLine(null);
              }}
              onRejectPending={(pendingKey) => rejectMutation.mutate(pendingKey)}
              isRejecting={rejectMutation.isPending}
              onOpenEditDrawer={openMentionEditDrawer}
              onJumpLineIndex={setActiveLineIndex}
              onOpenFullConcept={(entry) => {
                if (entry.item.kind === "certified" && entry.item.id) {
                  onOpenCertifiedConcept(entry.item.id);
                } else if (entry.item.kind === "pending" && entry.item.pending_key) {
                  onOpenPendingConcept(entry.item.pending_key);
                }
              }}
              onOpenInGraph={onOpenInGraph}
            />
          </SidePanel>
        }
      >
        <div className="space-y-5" data-testid="document-detail-view">
          <SemanticPageTitle title={doc.title || "文档详情"} />
          {doc.status === "drifted" ? (
            <Alert
              type="warning"
              showIcon
              title="检测到原文有改动，核对无误后可更新基线。"
              data-testid="document-drifted-banner"
              action={
                <Button
                  type="primary"
                  size="small"
                  icon={<CheckCircleOutlined />}
                  onClick={() => acknowledgeMutation.mutate()}
                  loading={acknowledgeMutation.isPending}
                  data-testid="btn-acknowledge-document"
                >
                  {acknowledgeMutation.isPending ? "更新中..." : "已核对，更新基线"}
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

          <div
            className="flex items-center justify-between gap-3 pb-2"
            style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              {fromConceptId ? (
                <Button
                  size="small"
                  icon={<ArrowLeftOutlined />}
                  onClick={() => onOpenCertifiedConcept(fromConceptId)}
                  data-testid="btn-back-to-source-concept"
                >
                  {fromConceptName ? `返回概念「${fromConceptName}」` : "返回原概念"}
                </Button>
              ) : null}
              <Typography.Title level={4} className="truncate">
                {doc.title}
              </Typography.Title>
              {detailQuery.data?.pii_tagged ? (
                <Tooltip
                  title={
                    detailQuery.data.pii_hit_summary
                      ? `含敏感信息：${detailQuery.data.pii_hit_summary}`
                      : "含敏感信息（系统只读标记）"
                  }
                >
                  <Tag
                    color="warning"
                    className="shrink-0"
                    style={{ marginInlineEnd: 0 }}
                    data-testid="document-detail-pii-tag"
                  >
                    PII
                  </Tag>
                </Tooltip>
              ) : null}
            </div>
          </div>

          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="m-0 font-semibold" style={{ color: token.colorText }}>
                原文预览
              </h2>
              <span style={{ color: token.colorTextTertiary }}>
                {activeEntry
                  ? `已高亮「${activeEntry.item.name}」（共 ${activeEntry.lines.length} 处）`
                  : "划词新建概念，点击高亮词查看要点"}
              </span>
            </div>
            <WikilinkMarkdownPreview
              content={content_markdown}
              targetConceptMap={targetConceptMap}
              lineBindingByLine={lineBindingByLine}
              ambiguousWikilinks={ambiguousWikilinks}
              plainTextConcepts={plainTextConcepts}
              existingConcepts={existingConceptOptions}
              isLinkingExisting={linkExistingMutation.isPending}
              linkExistingError={linkExistingError}
              activeEntityKey={activeEntityKey}
              focusedLine={focusedLine}
              onSelectConcept={handleSelectConceptEntity}
              onCreateFromSelection={({ text, lineNo, excerpt, existingConflictName }) => {
                setActiveEntityKey(null);
                setDrawerTarget({
                  kind: "create",
                  selectedText: text,
                  lineNo,
                  excerpt,
                  existingConflictName,
                });
              }}
              onInspectExistingFromSelection={(conceptId, lineNo) => {
                const entityKey = `certified::${conceptId}`;
                if (docCertifiedEntityById.has(conceptId)) {
                  handleSelectConceptEntity(entityKey, lineNo);
                } else {
                  const found = existingConceptOptions.find((c) => c.id === conceptId);
                  setDrawerTarget({
                    kind: "certified",
                    entityKey,
                    conceptId,
                    name: found?.name ?? "概念详情",
                    lineNo,
                  });
                }
              }}
              onLinkExistingFromSelection={async (params) => {
                try {
                  await linkExistingMutation.mutateAsync(params);
                  return true;
                } catch {
                  return false;
                }
              }}
            />
          </section>
        </div>
      </SinglePageView>

      <DocumentConceptDrawerHost
        drawerTarget={drawerTarget}
        onClose={() => setDrawerTarget(null)}
        documentId={doc.id}
        documentRelativePath={doc.relative_path}
        documentContentHash={doc.content_hash}
        libraryName={libraryName}
        sourceTags={sourceTags}
        onSelectDocument={(targetDocId) => onSelectDocument?.(targetDocId)}
        onOpenCertifiedConcept={(conceptId) => {
          setDrawerTarget(null);
          onOpenCertifiedConcept(conceptId);
        }}
        onOpenPendingConcept={(pendingKey) => {
          setDrawerTarget(null);
          onOpenPendingConcept(pendingKey);
        }}
        onOpenInGraph={onOpenInGraph}
        onQuickCreated={(conceptId, conceptName, lineNo) => {
          const nextEntityKey = `certified::${conceptId}`;
          setActiveEntityKey(nextEntityKey);
          setActiveLineIndex(0);
          setDrawerTarget({
            kind: "certified",
            entityKey: nextEntityKey,
            conceptId,
            name: conceptName,
            lineNo,
          });
        }}
        onPendingConfirmed={(conceptId, conceptName, lineNo) => {
          const nextEntityKey = `certified::${conceptId}`;
          setActiveEntityKey(nextEntityKey);
          setDrawerTarget((prev) =>
            prev && prev.kind !== "create"
              ? {
                  kind: "certified",
                  entityKey: nextEntityKey,
                  conceptId,
                  name: prev.name || conceptName,
                  lineNo: prev.lineNo ?? lineNo,
                }
              : null,
          );
        }}
        onDrawerNameResolved={(resolvedName) => {
          setDrawerTarget((prev) =>
            prev && prev.kind === "certified" && prev.name !== resolvedName
              ? { ...prev, name: resolvedName }
              : prev,
          );
        }}
        onSwitchDrawerConcept={(peerConceptId) => {
          const peerKey = `certified::${peerConceptId}`;
          setDrawerTarget({
            kind: "certified",
            entityKey: peerKey,
            conceptId: peerConceptId,
            name: "概念详情",
            lineNo: null,
          });
        }}
      />
    </div>
  );
}
