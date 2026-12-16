import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { SinglePageView } from "@/components/shell/SinglePageView";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { DEFAULT_DOMAIN_ID, type Domain } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { AiConsentModal } from "./AiConsentModal";
import { DocumentConceptDrawers } from "./DocumentConceptDrawers";
import { DocumentDetailHeaderBar } from "./DocumentDetailHeaderBar";
import { DocumentDetailLoadError, DocumentDetailLoading } from "./DocumentDetailStates";
import { MarkdownSourcePreview } from "./DocumentFrontmatterSection";
import { DocumentInspector } from "./DocumentInspector";
import { WikilinkMarkdownPreview } from "./WikilinkMarkdownPreview";
import { useDocumentDetailActions } from "./useDocumentDetailActions";
import { useDocumentLocation } from "./useDocumentLocation";
import { useDocumentMentionModel } from "./useDocumentMentionModel";
import { useLinkExistingConcept } from "./useLinkExistingConcept";

export interface DocumentDetailViewProps {
  documentId: string;
  initialLine?: number;
  fromConceptId?: string;
  fromConceptName?: string;
  libraryName: string;
  onSelectDocument?: (documentId: string, lineNo?: number) => void;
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

  const {
    activeEntityKey,
    setActiveEntityKey,
    activeLineIndex,
    setActiveLineIndex,
    setJumpLine,
    drawerTarget,
    setDrawerTarget,
    focusedLine,
    handleSelectConceptEntity,
    openMentionEditDrawer,
    clearHighlight,
    clearRejectedPending,
  } = useDocumentLocation({
    documentId,
    initialLine,
    fromConceptId,
    detailLoaded: Boolean(detailQuery.data),
    enrichedMentions,
  });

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
  } = useDocumentDetailActions(documentId, clearRejectedPending);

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
          <DocumentInspector
            documentId={doc.id}
            authorUserId={doc.author_user_id}
            contentMarkdown={content_markdown}
            relativePath={doc.relative_path}
            libraryName={libraryName}
            sourceTags={sourceTags}
            resolvedDomains={resolved_domains}
            customDomains={customDomains}
            domainTogglePendingId={
              domainLinkMutation.isPending ? (domainLinkMutation.variables?.domainId ?? null) : null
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
            onClearHighlight={clearHighlight}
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
            onOpenDocument={onSelectDocument}
            onJumpCurrentLine={(lineNo) => {
              setActiveEntityKey(null);
              setJumpLine(lineNo);
            }}
            onRunDiscovery={() => triggerDiscover()}
            isDiscovering={discoverMutation.isPending}
          />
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
                documentLinks={detailQuery.data.document_links}
                onOpenDocument={onSelectDocument}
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
