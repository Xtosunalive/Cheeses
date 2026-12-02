import { ObsidianFileActions, SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
import { SinglePageView } from "@/components/shell/SinglePageView";
import { Button } from "@/components/ui/Button";
import { ConceptStatusBadge, DocumentStatusBadge } from "@/components/ui/StatusBadge";
import { CertifiedConceptDetail } from "@/features/concepts/CertifiedConceptDetail";
import { PendingConceptDetail } from "@/features/concepts/PendingConceptDetail";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { getConceptPaletteVars } from "@/lib/concept-palette";
import { formatLocatorLabel } from "@/lib/obsidian";
import { queryKeys } from "@/lib/query-keys";
import {
  CheckCircleOutlined,
  DownOutlined,
  ExpandOutlined,
  RightOutlined,
} from "@ant-design/icons";
import { type DocumentMentionedConcept, normalizeTerm } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Card, Drawer, Space, Spin, Tag } from "antd";
import { useEffect, useMemo, useState } from "react";
import { DocumentConceptReadingCard } from "./DocumentConceptReadingCard";
import { QuickCreateConceptForm } from "./QuickCreateConceptForm";
import {
  type DocumentConceptTokenInfo,
  type PlainTextConceptTarget,
  WikilinkMarkdownPreview,
} from "./WikilinkMarkdownPreview";

type DocumentConceptDrawerTarget =
  | { kind: "pending"; entityKey: string; pendingKey: string; name: string; lineNo: number | null }
  | {
      kind: "certified";
      entityKey: string;
      conceptId: string;
      name: string;
      lineNo: number | null;
    }
  | {
      kind: "create";
      selectedText: string;
      lineNo: number;
      excerpt: string;
      existingConflictName?: string;
    };

function parseLocatorLine(locator?: string | null): number | null {
  if (!locator) return null;
  const match = /^L?(\d+)$/i.exec(locator.trim());
  if (!match?.[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function getMentionEntityKey(item: DocumentMentionedConcept): string {
  if (item.kind === "certified" && item.id) {
    return `certified::${item.id}`;
  }
  return `pending::${item.pending_key ?? normalizeTerm(item.name)}`;
}

function getMentionLines(item: DocumentMentionedConcept): number[] {
  if (item.lines && item.lines.length > 0) {
    return item.lines;
  }
  const parsed = parseLocatorLine(item.locator);
  return parsed ? [parsed] : [];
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
  const [linkExistingError, setLinkExistingError] = useState<string | null>(null);
  const [activeEntityKey, setActiveEntityKey] = useState<string | null>(null);
  const [activeLineIndex, setActiveLineIndex] = useState(0);
  const [drawerTarget, setDrawerTarget] = useState<DocumentConceptDrawerTarget | null>(null);

  const detailQuery = useQuery({
    queryKey: queryKeys.documentDetail(documentId),
    queryFn: () => apiClient.getDocumentDetail(documentId),
  });

  const certifiedListQuery = useQuery({
    queryKey: queryKeys.concepts({ status: "certified" }),
    queryFn: () => apiClient.listConcepts({ status: "certified" }),
  });

  const existingConceptOptions = useMemo(() => {
    return (certifiedListQuery.data?.items ?? [])
      .filter((item) => item.certification === "certified" && item.format_status === "valid")
      .map((item) => ({
        id: item.id,
        name: item.name,
        aliases: item.aliases,
      }));
  }, [certifiedListQuery.data]);

  const linkExistingMutation = useMutation({
    mutationFn: async (params: {
      conceptId: string;
      addAsAlias: boolean;
      selectedText: string;
      lineNo: number;
      excerpt: string;
    }) => {
      const currentDoc = detailQuery.data?.document;
      if (!currentDoc) {
        throw new Error("当前文档尚未加载完成");
      }
      const conceptDetail = await apiClient.getConceptDetail(params.conceptId);
      const c = conceptDetail.concept;
      const nextAliases = [...c.aliases];
      const trimmedSelected = params.selectedText.trim();
      const normSelected = normalizeTerm(trimmedSelected);
      if (
        params.addAsAlias &&
        trimmedSelected &&
        normSelected !== normalizeTerm(c.name) &&
        !nextAliases.some((a) => normalizeTerm(a) === normSelected)
      ) {
        nextAliases.push(trimmedSelected);
      }

      await apiClient.updateConcept(params.conceptId, {
        name: c.name,
        aliases: nextAliases,
        summary: c.summary,
        key_points: c.key_points,
        tags: c.tags,
        properties: c.properties,
        append_evidence: {
          document_id: currentDoc.id,
          relative_path: currentDoc.relative_path,
          content_hash: currentDoc.content_hash,
          locator: `L${params.lineNo}`,
          excerpt: params.excerpt.slice(0, 280),
        },
        expected_file_sha256: conceptDetail.file_sha256,
      });

      return { conceptId: params.conceptId };
    },
    onSuccess: async ({ conceptId }) => {
      setLinkExistingError(null);
      setActionError(null);
      await queryClient.invalidateQueries();
      setActiveEntityKey(`certified::${conceptId}`);
      setActiveLineIndex(0);
    },
    onError: (err) => {
      setLinkExistingError(
        err instanceof ApiClientError ? err.message : "关联已有概念失败，请重试。",
      );
    },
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

  // Sort pending concepts ahead of certified concepts; within each group sort strictly ascending by first line number
  const enrichedMentions = useMemo(() => {
    const sorted = [...mentionedConcepts].sort((a, b) => {
      if (a.kind !== b.kind) {
        return a.kind === "pending" ? -1 : 1;
      }
      const lineA = getMentionLines(a)[0] ?? Number.MAX_SAFE_INTEGER;
      const lineB = getMentionLines(b)[0] ?? Number.MAX_SAFE_INTEGER;
      if (lineA !== lineB) {
        return lineA - lineB;
      }
      return a.name.localeCompare(b.name, "zh-CN");
    });

    return sorted.map((item, idx) => ({
      item,
      entityKey: getMentionEntityKey(item),
      colorIndex: idx,
      lines: getMentionLines(item),
    }));
  }, [mentionedConcepts]);

  const pendingMentions = useMemo(
    () => enrichedMentions.filter((e) => e.item.kind === "pending"),
    [enrichedMentions],
  );
  const certifiedMentions = useMemo(
    () => enrichedMentions.filter((e) => e.item.kind === "certified"),
    [enrichedMentions],
  );

  // Map normalized wikilink target -> concept identity & assigned palette color
  // Ensures canonical name and aliases (e.g. [[Apache Kafka]] & [[Kafka]]) share the EXACT same color
  const targetConceptMap = useMemo(() => {
    const map = new Map<string, DocumentConceptTokenInfo>();
    for (const entry of enrichedMentions) {
      const info: DocumentConceptTokenInfo = {
        entityKey: entry.entityKey,
        name: entry.item.name,
        colorIndex: entry.colorIndex,
        kind: entry.item.kind,
      };
      const nameNorm = normalizeTerm(entry.item.name);
      if (nameNorm) map.set(nameNorm, info);
      if (entry.item.pending_key) {
        map.set(normalizeTerm(entry.item.pending_key), info);
      }
      for (const rawTarget of entry.item.matched_targets ?? []) {
        const norm = normalizeTerm(rawTarget);
        if (norm) map.set(norm, info);
      }
    }
    return map;
  }, [enrichedMentions]);

  const plainTextConcepts = useMemo<PlainTextConceptTarget[]>(() => {
    const list: PlainTextConceptTarget[] = [];
    for (const entry of enrichedMentions) {
      const hasEvidenceLines = (entry.item.evidence_lines?.length ?? 0) > 0;
      if (entry.item.match_source === "evidence" || hasEvidenceLines) {
        const terms = entry.item.matched_targets?.length
          ? entry.item.matched_targets
          : [entry.item.name];
        list.push({
          entityKey: entry.entityKey,
          name: entry.item.name,
          colorIndex: entry.colorIndex,
          kind: entry.item.kind,
          terms,
          evidenceLines: entry.item.evidence_lines,
        });
      }
    }
    return list;
  }, [enrichedMentions]);

  const docCertifiedEntityById = useMemo(() => {
    const map = new Map<string, { entityKey: string; colorIndex: number; name: string }>();
    for (const entry of enrichedMentions) {
      if (entry.item.kind === "certified" && entry.item.id) {
        map.set(entry.item.id, {
          entityKey: entry.entityKey,
          colorIndex: entry.colorIndex,
          name: entry.item.name,
        });
      }
    }
    return map;
  }, [enrichedMentions]);

  const activeEntry = useMemo(
    () => enrichedMentions.find((e) => e.entityKey === activeEntityKey) ?? null,
    [enrichedMentions, activeEntityKey],
  );

  const focusedLine = useMemo(() => {
    if (activeEntry && activeEntry.lines.length > 0) {
      const clampedIdx = Math.min(activeLineIndex, activeEntry.lines.length - 1);
      return activeEntry.lines[clampedIdx] ?? activeEntry.lines[0] ?? null;
    }
    return drawerTarget?.lineNo ?? null;
  }, [activeEntry, activeLineIndex, drawerTarget]);

  const handleSelectConceptEntity = (entityKey: string, clickedLineNo?: number) => {
    const entry = enrichedMentions.find((e) => e.entityKey === entityKey);
    if (!entry) return;

    if (activeEntityKey === entityKey && clickedLineNo === undefined) {
      setActiveEntityKey(null);
      setActiveLineIndex(0);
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

  const { document: doc, content_markdown } = detailQuery.data;

  const renderMentionRow = ({
    item,
    entityKey,
    colorIndex,
    lines,
  }: (typeof enrichedMentions)[number]) => {
    const isExpanded = activeEntityKey === entityKey;
    const palette = getConceptPaletteVars(colorIndex);
    const firstLineNo = lines[0] ?? parseLocatorLine(item.locator);
    const locatorText =
      lines.length > 1
        ? `${formatLocatorLabel(item.locator)} 共 ${lines.length} 处`
        : formatLocatorLabel(item.locator);

    const openEditDrawer = () => {
      setActiveEntityKey(entityKey);
      setActiveLineIndex(0);
      if (item.kind === "certified" && item.id) {
        setDrawerTarget({
          kind: "certified",
          entityKey,
          conceptId: item.id,
          name: item.name,
          lineNo: firstLineNo,
        });
      } else if (item.kind === "pending" && item.pending_key) {
        setDrawerTarget({
          kind: "pending",
          entityKey,
          pendingKey: item.pending_key,
          name: item.name,
          lineNo: firstLineNo,
        });
      }
    };

    return (
      <div
        key={entityKey}
        className="rounded-[8px] border-hairline bg-[var(--surface-elevated)] px-2.5 py-2 transition-all"
        style={
          isExpanded
            ? {
                borderColor: palette.dot,
                boxShadow: `0 0 0 1px ${palette.border}`,
              }
            : undefined
        }
        data-testid="mentioned-concept-row"
        data-concept-name={item.name}
        data-concept-kind={item.kind}
        data-concept-key={entityKey}
        data-color-index={colorIndex}
        data-expanded={isExpanded ? "true" : "false"}
      >
        <button
          type="button"
          onClick={() => handleSelectConceptEntity(entityKey)}
          className="flex w-full items-center justify-between gap-2 text-left bg-transparent border-0 p-0 cursor-pointer"
          data-testid="btn-toggle-mentioned-concept"
        >
          <span className="flex items-center gap-2 min-w-0">
            <span
              className="h-2.5 w-2.5 rounded-full shrink-0"
              style={{ backgroundColor: palette.dot }}
              aria-hidden="true"
            />
            <span className="t-13 font-medium text-[var(--text-primary)] truncate">
              {item.name}
            </span>
          </span>
          <span className="flex items-center gap-1.5 shrink-0">
            <span className="t-12 font-mono tabular-nums text-[var(--text-muted)]">
              {locatorText}
            </span>
            {isExpanded ? (
              <DownOutlined className="text-[10px] text-[var(--text-muted)]" aria-hidden="true" />
            ) : (
              <RightOutlined className="text-[10px] text-[var(--text-muted)]" aria-hidden="true" />
            )}
          </span>
        </button>

        {!isExpanded && item.kind === "pending" && item.pending_key ? (
          <div className="mt-2 flex items-center justify-end gap-1.5">
            <Button
              variant="primary"
              size="sm"
              onClick={openEditDrawer}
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
          </div>
        ) : isExpanded ? (
          <DocumentConceptReadingCard
            kind={item.kind}
            conceptId={item.id}
            pendingKey={item.pending_key}
            lines={lines}
            activeLineIndex={activeLineIndex}
            docCertifiedEntityById={docCertifiedEntityById}
            onJumpLineIndex={setActiveLineIndex}
            onSelectPeerConcept={(peerKey) => handleSelectConceptEntity(peerKey)}
            onOpenEditDrawer={openEditDrawer}
            onOpenFullConcept={() => {
              if (item.kind === "certified" && item.id) {
                onOpenCertifiedConcept(item.id);
              } else if (item.kind === "pending" && item.pending_key) {
                onOpenPendingConcept(item.pending_key);
              }
            }}
            onOpenInGraph={onOpenInGraph}
            onRejectPending={
              item.kind === "pending" && item.pending_key
                ? () => rejectMutation.mutate(item.pending_key!)
                : undefined
            }
            isRejecting={rejectMutation.isPending}
          />
        ) : null}
      </div>
    );
  };

  return (
    <div className="relative flex h-full w-full min-h-0 flex-1 overflow-hidden">
      <SinglePageView
        rightInsetPx={drawerTarget ? 164 : 0}
        sidePanel={
          <SidePanel title="文档信息" widthClass="w-[316px]">
            {/* Basic metadata pinned first: sync status + unified Obsidian jump + source tags */}
            <SidePanelSection>
              <div className="flex items-center justify-between gap-2">
                <DocumentStatusBadge status={doc.status} testId="doc-detail-status-badge" />
                <ObsidianFileActions libraryName={libraryName} relativePath={doc.relative_path} />
              </div>
              {sourceTags.length > 0 ? (
                <div className="space-y-1.5 pt-1">
                  <div className="t-12 text-[var(--text-muted)]">
                    原文标签（{sourceTags.length}）
                  </div>
                  <div className="flex flex-wrap gap-1.5" data-testid="document-source-tags">
                    {sourceTags.map((tag) => (
                      <Tag key={tag} style={{ marginInlineEnd: 0 }}>
                        #{tag}
                      </Tag>
                    ))}
                  </div>
                </div>
              ) : null}
            </SidePanelSection>

            {/* Concepts section: grouped by status (no per-card redundant badges), sorted ascending by line number */}
            <SidePanelSection
              title={`本文概念（${enrichedMentions.length}）`}
              extra={
                activeEntityKey ? (
                  <button
                    type="button"
                    onClick={() => {
                      setActiveEntityKey(null);
                      setActiveLineIndex(0);
                    }}
                    className="t-12 text-[var(--accent-text)] hover:underline cursor-pointer bg-transparent border-0 p-0"
                    data-testid="btn-clear-concept-highlight"
                  >
                    清除高亮
                  </button>
                ) : null
              }
            >
              <div data-testid="document-mentioned-concepts" className="space-y-3">
                {enrichedMentions.length === 0 ? (
                  <div className="rounded-[6px] border-hairline bg-[var(--surface-elevated)] px-2.5 py-2 t-12 text-[var(--text-muted)]">
                    本文暂未发现关联或待确认概念
                  </div>
                ) : (
                  <>
                    {pendingMentions.length > 0 ? (
                      <div className="space-y-1.5" data-testid="mentioned-group-pending">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5">
                            <ConceptStatusBadge certification="pending" formatStatus="valid" />
                            <span className="t-12 tabular-nums text-[var(--text-muted)]">
                              （{pendingMentions.length}）
                            </span>
                          </span>
                          <span className="t-12 text-[var(--text-muted)]">按行号排序</span>
                        </div>
                        <div className="space-y-1.5">{pendingMentions.map(renderMentionRow)}</div>
                      </div>
                    ) : null}

                    {certifiedMentions.length > 0 ? (
                      <div className="space-y-1.5" data-testid="mentioned-group-certified">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5">
                            <ConceptStatusBadge certification="certified" formatStatus="valid" />
                            <span className="t-12 tabular-nums text-[var(--text-muted)]">
                              （{certifiedMentions.length}）
                            </span>
                          </span>
                          {pendingMentions.length === 0 ? (
                            <span className="t-12 text-[var(--text-muted)]">按行号排序</span>
                          ) : null}
                        </div>
                        <div className="space-y-1.5">{certifiedMentions.map(renderMentionRow)}</div>
                      </div>
                    ) : null}
                  </>
                )}
              </div>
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

          <div className="pb-2 border-b-hairline">
            <h1 className="t-16 font-semibold text-[var(--text-primary)] m-0">{doc.title}</h1>
          </div>

          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="t-13 font-semibold text-[var(--text-primary)] m-0">原文预览</h2>
              <span className="t-12 text-[var(--text-muted)]">
                {activeEntry
                  ? `已高亮「${activeEntry.item.name}」（共 ${activeEntry.lines.length} 处）`
                  : "划词新建概念，点击高亮词查看要点"}
              </span>
            </div>
            <WikilinkMarkdownPreview
              content={content_markdown}
              targetConceptMap={targetConceptMap}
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
                setLinkExistingError(null);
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
            drawerTarget.kind === "create" ? (
              <Space size={8} className="min-w-0">
                <span className="truncate font-semibold">
                  新建概念：{drawerTarget.selectedText}
                </span>
                <Tag color="processing" style={{ marginInlineEnd: 0 }}>
                  划词提炼
                </Tag>
              </Space>
            ) : (
              <Space size={8} className="min-w-0">
                <span className="truncate font-semibold">{drawerTarget.name}</span>
                <ConceptStatusBadge
                  certification={drawerTarget.kind === "certified" ? "certified" : "pending"}
                  formatStatus="valid"
                />
              </Space>
            )
          ) : null
        }
        extra={
          drawerTarget && drawerTarget.kind !== "create" ? (
            <Button
              variant="secondary"
              size="sm"
              icon={<ExpandOutlined />}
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
              全屏打开概念页
            </Button>
          ) : null
        }
        styles={{
          body: { padding: 16 },
        }}
      >
        <div data-testid="doc-concept-drawer">
          {drawerTarget?.kind === "create" ? (
            <QuickCreateConceptForm
              key={`${drawerTarget.selectedText}-${drawerTarget.lineNo}-${drawerTarget.existingConflictName ?? ""}`}
              initialName={drawerTarget.selectedText}
              existingConflictName={drawerTarget.existingConflictName}
              documentId={doc.id}
              relativePath={doc.relative_path}
              contentHash={doc.content_hash}
              lineNo={drawerTarget.lineNo}
              excerpt={drawerTarget.excerpt}
              suggestedTags={sourceTags}
              onCreated={(conceptId, conceptName) => {
                const nextEntityKey = `certified::${conceptId}`;
                setActiveEntityKey(nextEntityKey);
                setActiveLineIndex(0);
                setDrawerTarget({
                  kind: "certified",
                  entityKey: nextEntityKey,
                  conceptId,
                  name: conceptName,
                  lineNo: drawerTarget.lineNo,
                });
              }}
              onCancel={() => setDrawerTarget(null)}
            />
          ) : drawerTarget?.kind === "pending" ? (
            <PendingConceptDetail
              mode="drawer"
              pendingKey={drawerTarget.pendingKey}
              suggestedTags={sourceTags}
              onConfirmed={(conceptId) => {
                const nextEntityKey = `certified::${conceptId}`;
                setActiveEntityKey(nextEntityKey);
                setDrawerTarget((prev) =>
                  prev && prev.kind !== "create"
                    ? {
                        kind: "certified",
                        entityKey: nextEntityKey,
                        conceptId,
                        name: prev.name,
                        lineNo: prev.lineNo,
                      }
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
                const peerKey = `certified::${peerConceptId}`;
                setDrawerTarget({
                  kind: "certified",
                  entityKey: peerKey,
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
