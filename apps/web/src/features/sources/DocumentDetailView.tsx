import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { SidePanel } from "@/components/shell/SidePanel";
import { SinglePageView } from "@/components/shell/SinglePageView";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { DEFAULT_DOMAIN_ID, type Domain } from "@cheeses/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { AiConsentModal } from "./AiConsentModal";
import { DocumentAuthorSection } from "./DocumentAuthorSection";
import type { DocumentConceptDrawerTarget } from "./DocumentConceptDrawerHost";
import { DocumentConceptDrawers } from "./DocumentConceptDrawers";
import { DocumentDetailHeaderBar } from "./DocumentDetailHeaderBar";
import { DocumentDetailLoadError, DocumentDetailLoading } from "./DocumentDetailStates";
import { DocumentFrontmatterSection, MarkdownSourcePreview } from "./DocumentFrontmatterSection";
import { DocumentMentionedConceptsPanel } from "./DocumentMentionedConceptsPanel";
import { DocumentMismatchBanner } from "./DocumentMismatchBanner";
import { WikilinkMarkdownPreview } from "./WikilinkMarkdownPreview";
import { useDocumentDetailActions } from "./useDocumentDetailActions";
import { useDocumentMentionModel } from "./useDocumentMentionModel";
import { useInitialConceptJump } from "./useInitialConceptJump";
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
  onOpenZone?: (zoneId: string) => void;
  onOpenLogs?: () => void;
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
  onOpenZone,
  onOpenLogs,
}: DocumentDetailViewProps) {
  const queryClient = useQueryClient();
  const {
    actionError,
    setActionError,
    acknowledgeMutation,
    discoverMutation,
    triggerDiscover,
    rejectMutation,
    domainLinkMutation,
    stashPendingMutation,
    consentRequired,
    dismissConsentRequired,
  } = useDocumentDetailActions(documentId, (rejectedPendingKey) => {
    const rejectedKey = `pending::${rejectedPendingKey}`;
    setActiveEntityKey((prev) => (prev === rejectedKey ? null : prev));
    setDrawerTarget((prev) =>
      prev?.kind === "pending" && prev.pendingKey === rejectedPendingKey ? null : prev,
    );
  });
  const [activeEntityKey, setActiveEntityKey] = useState<string | null>(null);
  const [activeLineIndex, setActiveLineIndex] = useState(0);
  const [jumpLine, setJumpLine] = useState<number | null>(initialLine ?? null);
  const [drawerTarget, setDrawerTarget] = useState<DocumentConceptDrawerTarget | null>(null);
  const [readerState, setReaderState] = useState<{
    docId: string;
    quickStash: boolean;
    showLineNumbers: boolean;
    viewMode: "preview" | "source";
  }>({ docId: documentId, quickStash: false, showLineNumbers: false, viewMode: "preview" });
  const quickStashMode = readerState.docId === documentId && readerState.quickStash;

  const detailQuery = useQuery({
    queryKey: queryKeys.documentDetail(documentId),
    queryFn: () => apiClient.getDocumentDetail(documentId),
  });

  const certifiedListQuery = useQuery({
    queryKey: queryKeys.concepts({ status: "certified" }),
    queryFn: () => apiClient.listConcepts({ status: "certified" }),
  });

  // 「所属知识域」挂载浮层数据源：全部自定义知识域（不含默认域）
  const domainsQuery = useQuery({
    queryKey: queryKeys.domains,
    queryFn: apiClient.listDomains,
    staleTime: 30_000,
  });
  const customDomains = useMemo<Domain[]>(
    () => (domainsQuery.data?.domains ?? []).filter((domain) => domain.id !== DEFAULT_DOMAIN_ID),
    [domainsQuery.data],
  );

  const {
    sourceTags,
    ambiguousWikilinks,
    enrichedMentions,
    pendingMentions,
    certifiedMentions,
    targetConceptMap,
    lineBindingByLine,
    plainTextConcepts,
    docCertifiedEntityById,
    existingConceptOptions,
  } = useDocumentMentionModel(detailQuery.data, certifiedListQuery.data?.items ?? []);

  useInitialConceptJump({
    documentId,
    initialLine,
    fromConceptId,
    detailLoaded: Boolean(detailQuery.data),
    enrichedMentions,
    setJumpLine,
    setActiveEntityKey,
    setActiveLineIndex,
  });

  const activeEntry = useMemo(
    () => enrichedMentions.find((e) => e.entityKey === activeEntityKey) ?? null,
    [enrichedMentions, activeEntityKey],
  );

  const focusedLine = useMemo(() => {
    if (activeEntry?.lines.length) {
      const clampedIdx = Math.min(activeLineIndex, activeEntry.lines.length - 1);
      return activeEntry.lines[clampedIdx] ?? activeEntry.lines[0] ?? null;
    }
    return drawerTarget?.lineNo ?? jumpLine;
  }, [activeEntry, activeLineIndex, drawerTarget, jumpLine]);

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
    if (target.kind !== "create") {
      setActiveEntityKey(target.entityKey);
      setActiveLineIndex(0);
    }
    setDrawerTarget(target);
  };

  if (detailQuery.isLoading) return <DocumentDetailLoading />;
  if (detailQuery.isError || !detailQuery.data) {
    return (
      <DocumentDetailLoadError
        error={detailQuery.error}
        onRetry={() => void detailQuery.refetch()}
        onBackToOverview={onBackToOverview}
      />
    );
  }

  const { document: doc, content_markdown, resolved_domains } = detailQuery.data;

  const handleToggleDocumentDomain = (domain: Domain, nextLinked: boolean) => {
    const nextIds = nextLinked
      ? [...domain.linked_doc_ids, doc.id]
      : domain.linked_doc_ids.filter((id) => id !== doc.id);
    domainLinkMutation.mutate({ domainId: domain.id, linkedDocIds: nextIds });
  };

  return (
    <div className="relative flex h-full w-full min-h-0 flex-1 overflow-hidden">
      <SinglePageView
        rightInsetPx={drawerTarget ? 164 : 0}
        sidePanel={
          <SidePanel ariaLabel="文档信息与操作">
            <DocumentAuthorSection documentId={doc.id} authorUserId={doc.author_user_id} />
            <DocumentFrontmatterSection contentMarkdown={content_markdown} />
            <DocumentMentionedConceptsPanel
              relativePath={doc.relative_path}
              libraryName={libraryName}
              sourceTags={sourceTags}
              resolvedDomains={resolved_domains}
              customDomains={customDomains}
              domainTogglePendingId={
                domainLinkMutation.isPending
                  ? (domainLinkMutation.variables?.domainId ?? null)
                  : null
              }
              onOpenZone={(zoneId) => onOpenZone?.(zoneId)}
              onToggleDocumentDomain={handleToggleDocumentDomain}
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
              onOpenFullConcept={({ item }) =>
                item.kind === "certified" && item.id
                  ? onOpenCertifiedConcept(item.id)
                  : item.kind === "pending" && item.pending_key
                    ? onOpenPendingConcept(item.pending_key)
                    : undefined
              }
              onOpenInGraph={onOpenInGraph}
              onRunDiscovery={() => triggerDiscover()}
              isDiscovering={discoverMutation.isPending}
            />
          </SidePanel>
        }
      >
        <div className="flex flex-col gap-7" data-testid="document-detail-view">
          <SemanticPageTitle title={doc.title || "文档详情"} />
          <DocumentDetailHeaderBar
            docTitle={doc.title}
            docStatus={doc.status}
            piiTagged={detailQuery.data?.pii_tagged}
            piiHitSummary={detailQuery.data?.pii_hit_summary}
            fromConceptId={fromConceptId}
            fromConceptName={fromConceptName}
            actionError={actionError}
            onDismissActionError={() => setActionError(null)}
            onAcknowledge={() => acknowledgeMutation.mutate()}
            isAcknowledging={acknowledgeMutation.isPending}
            onOpenCertifiedConcept={onOpenCertifiedConcept}
            quickStashMode={quickStashMode}
            onQuickStashModeChange={(quickStash) =>
              setReaderState((prev) => ({ ...prev, docId: documentId, quickStash }))
            }
            contentMarkdown={content_markdown}
            showLineNumbers={readerState.showLineNumbers}
            onShowLineNumbersChange={(showLineNumbers) =>
              setReaderState((prev) => ({ ...prev, showLineNumbers }))
            }
            viewMode={readerState.viewMode}
            onViewModeChange={(viewMode) => setReaderState((prev) => ({ ...prev, viewMode }))}
            discoveryError={detailQuery.data?.discovery_error}
            isRetryingDiscovery={discoverMutation.isPending}
            onRetryDiscovery={() => triggerDiscover()}
            onOpenLogs={onOpenLogs}
          />

          <DocumentMismatchBanner documentId={doc.id} />

          <section>
            {readerState.viewMode === "source" ? (
              <MarkdownSourcePreview
                content={content_markdown}
                showLineNumbers={readerState.showLineNumbers}
              />
            ) : (
              <WikilinkMarkdownPreview
                showLineNumbers={readerState.showLineNumbers}
                onManageEvidence={onOpenCertifiedConcept}
                documentHash={doc.content_hash}
                documentId={doc.id}
                content={content_markdown}
                targetConceptMap={targetConceptMap}
                lineBindingByLine={lineBindingByLine}
                ambiguousWikilinks={ambiguousWikilinks}
                plainTextConcepts={plainTextConcepts}
                existingConcepts={existingConceptOptions}
                isLinkingExisting={linkExistingMutation.isPending}
                isStashingPending={stashPendingMutation.isPending}
                linkExistingError={linkExistingError}
                quickStashMode={quickStashMode}
                activeEntityKey={activeEntityKey}
                focusedLine={focusedLine}
                onSelectConcept={handleSelectConceptEntity}
                onStashFromSelection={({ text, lineNo, excerpt }) => {
                  stashPendingMutation.mutate({
                    name: text,
                    relativePath: doc.relative_path,
                    contentHash: doc.content_hash,
                    lineNo,
                    excerpt,
                  });
                }}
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
                onOpenCertifiedDrawer={(conceptId, name, lineNo) =>
                  openMentionEditDrawer({
                    kind: "certified",
                    entityKey: `certified::${conceptId}`,
                    conceptId,
                    name,
                    lineNo,
                  })
                }
                onOpenPendingDrawer={(pendingKey, name, lineNo) =>
                  openMentionEditDrawer({
                    kind: "pending",
                    entityKey: `pending::${pendingKey}`,
                    pendingKey,
                    name,
                    lineNo,
                  })
                }
                onOpenInGraph={onOpenInGraph}
                onInspectExistingFromSelection={(conceptId, lineNo) => {
                  const entityKey = `certified::${conceptId}`;
                  if (docCertifiedEntityById.has(conceptId)) {
                    handleSelectConceptEntity(entityKey, lineNo);
                    return;
                  }
                  const name =
                    existingConceptOptions.find((c) => c.id === conceptId)?.name ?? "概念详情";
                  setDrawerTarget({ kind: "certified", entityKey, conceptId, name, lineNo });
                }}
                onLinkExistingFromSelection={async (params) =>
                  linkExistingMutation.mutateAsync(params).then(
                    () => true,
                    () => false,
                  )
                }
              />
            )}
          </section>
        </div>
      </SinglePageView>

      <AiConsentModal
        open={consentRequired}
        confirming={discoverMutation.isPending}
        onConsentOnce={() => triggerDiscover({ oneTimeConsent: true })}
        onCancel={dismissConsentRequired}
      />

      <DocumentConceptDrawers
        drawerTarget={drawerTarget}
        setActiveEntityKey={setActiveEntityKey}
        setActiveLineIndex={setActiveLineIndex}
        setDrawerTarget={setDrawerTarget}
        documentId={doc.id}
        documentRelativePath={doc.relative_path}
        documentContentHash={doc.content_hash}
        libraryName={libraryName}
        sourceTags={sourceTags}
        onSelectDocument={(targetDocId) => onSelectDocument?.(targetDocId)}
        onOpenCertifiedConcept={onOpenCertifiedConcept}
        onOpenPendingConcept={onOpenPendingConcept}
        onOpenInGraph={onOpenInGraph}
      />
    </div>
  );
}
