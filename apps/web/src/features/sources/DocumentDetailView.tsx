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
import { DocumentDetailPreviewSection } from "./DocumentDetailPreviewSection";
import { DocumentDetailLoadError, DocumentDetailLoading } from "./DocumentDetailStates";
import { DocumentInspector } from "./DocumentInspector";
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

function useDocumentDetailQueries(documentId: string) {
  const detailQuery = useQuery({
    queryKey: queryKeys.documentDetail(documentId),
    queryFn: () => apiClient.getDocumentDetail(documentId),
  });
  const certifiedListQuery = useQuery({
    queryKey: queryKeys.concepts({ status: "certified" }),
    queryFn: () => apiClient.listConcepts({ status: "certified" }),
  });
  const domainsQuery = useQuery({
    queryKey: queryKeys.domains,
    queryFn: apiClient.listDomains,
    staleTime: 30_000,
  });
  const customDomains = useMemo<Domain[]>(
    () => (domainsQuery.data?.domains ?? []).filter((domain) => domain.id !== DEFAULT_DOMAIN_ID),
    [domainsQuery.data],
  );
  return { detailQuery, certifiedListQuery, customDomains };
}

export function DocumentDetailView(props: DocumentDetailViewProps) {
  const { documentId, initialLine, fromConceptId, fromConceptName, libraryName } = props;
  const [readerState, setReaderState] = useState<{
    docId: string;
    quickStash: boolean;
    showLineNumbers: boolean;
    viewMode: "preview" | "source";
  }>({ docId: documentId, quickStash: false, showLineNumbers: false, viewMode: "preview" });
  const quickStashMode = readerState.docId === documentId && readerState.quickStash;

  const { detailQuery, certifiedListQuery, customDomains } = useDocumentDetailQueries(documentId);
  const mentionModel = useDocumentMentionModel(
    detailQuery.data,
    certifiedListQuery.data?.items ?? [],
  );
  const loc = useDocumentLocation({
    documentId,
    initialLine,
    fromConceptId,
    detailLoaded: Boolean(detailQuery.data),
    enrichedMentions: mentionModel.enrichedMentions,
  });
  const actions = useDocumentDetailActions(documentId, loc.clearRejectedPending);
  const { mutation: linkExistingMutation, linkExistingError } = useLinkExistingConcept(
    detailQuery.data?.document,
    (conceptId) => {
      loc.setActiveEntityKey(`certified::${conceptId}`);
      loc.setActiveLineIndex(0);
    },
  );

  useEffect(() => {
    if (detailQuery.data?.document.relative_path) {
      props.onTitleResolved?.(detailQuery.data.document.relative_path);
    }
  }, [detailQuery.data?.document.relative_path, props.onTitleResolved]);

  if (detailQuery.isLoading) return <DocumentDetailLoading />;
  if (detailQuery.isError || !detailQuery.data) {
    return (
      <DocumentDetailLoadError
        error={detailQuery.error}
        onRetry={() => void detailQuery.refetch()}
        onBackToOverview={props.onBackToOverview}
      />
    );
  }

  const { document: doc, content_markdown, resolved_domains } = detailQuery.data;
  const handleToggleDocumentDomain = (domain: Domain, nextLinked: boolean) => {
    const nextIds = nextLinked
      ? [...domain.linked_doc_ids, doc.id]
      : domain.linked_doc_ids.filter((id) => id !== doc.id);
    actions.domainLinkMutation.mutate({ domainId: domain.id, linkedDocIds: nextIds });
  };

  return (
    <div className="relative flex h-full w-full min-h-0 flex-1 overflow-hidden">
      <SinglePageView
        rightInsetPx={loc.drawerTarget ? 164 : 0}
        sidePanel={
          <DocumentInspector
            documentId={doc.id}
            authorUserId={doc.author_user_id}
            contentMarkdown={content_markdown}
            relativePath={doc.relative_path}
            libraryName={libraryName}
            sourceTags={mentionModel.sourceTags}
            resolvedDomains={resolved_domains}
            customDomains={customDomains}
            domainTogglePendingId={
              actions.domainLinkMutation.isPending
                ? (actions.domainLinkMutation.variables?.domainId ?? null)
                : null
            }
            onOpenZone={(zoneId) => props.onOpenZone?.(zoneId)}
            onToggleDocumentDomain={handleToggleDocumentDomain}
            enrichedMentions={mentionModel.enrichedMentions}
            pendingMentions={mentionModel.pendingMentions}
            certifiedMentions={mentionModel.certifiedMentions}
            activeEntityKey={loc.activeEntityKey}
            activeLineIndex={loc.activeLineIndex}
            docCertifiedEntityById={mentionModel.docCertifiedEntityById}
            onSelectConceptEntity={loc.handleSelectConceptEntity}
            onClearHighlight={loc.clearHighlight}
            onRejectPending={(pendingKey) => actions.rejectMutation.mutate(pendingKey)}
            isRejecting={actions.rejectMutation.isPending}
            onOpenEditDrawer={loc.openMentionEditDrawer}
            onJumpLineIndex={loc.setActiveLineIndex}
            onOpenFullConcept={({ item }) =>
              item.kind === "certified" && item.id
                ? props.onOpenCertifiedConcept(item.id)
                : item.kind === "pending" && item.pending_key
                  ? props.onOpenPendingConcept(item.pending_key)
                  : undefined
            }
            onOpenInGraph={props.onOpenInGraph}
            onOpenDocument={props.onSelectDocument}
            onJumpCurrentLine={(lineNo) => {
              loc.setActiveEntityKey(null);
              loc.setJumpLine(lineNo);
            }}
            onRunDiscovery={() => actions.triggerDiscover()}
            isDiscovering={actions.discoverMutation.isPending}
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
            actionError={actions.actionError}
            onDismissActionError={() => actions.setActionError(null)}
            onAcknowledge={() => actions.acknowledgeMutation.mutate()}
            isAcknowledging={actions.acknowledgeMutation.isPending}
            onOpenCertifiedConcept={props.onOpenCertifiedConcept}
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
            isRetryingDiscovery={actions.discoverMutation.isPending}
            onRetryDiscovery={() => actions.triggerDiscover()}
            onOpenLogs={props.onOpenLogs}
          />
          <DocumentDetailPreviewSection
            viewMode={readerState.viewMode}
            showLineNumbers={readerState.showLineNumbers}
            quickStashMode={quickStashMode}
            docId={doc.id}
            docRelativePath={doc.relative_path}
            docContentHash={doc.content_hash}
            contentMarkdown={content_markdown}
            targetConceptMap={mentionModel.targetConceptMap}
            lineBindingByLine={mentionModel.lineBindingByLine}
            ambiguousWikilinks={mentionModel.ambiguousWikilinks}
            documentLinks={detailQuery.data.document_links}
            plainTextConcepts={mentionModel.plainTextConcepts}
            existingConceptOptions={mentionModel.existingConceptOptions}
            docCertifiedEntityById={mentionModel.docCertifiedEntityById}
            activeEntityKey={loc.activeEntityKey}
            focusedLine={loc.focusedLine}
            isLinkingExisting={linkExistingMutation.isPending}
            isStashingPending={actions.stashPendingMutation.isPending}
            linkExistingError={linkExistingError}
            onSelectConcept={loc.handleSelectConceptEntity}
            onSelectDocument={props.onSelectDocument}
            onOpenCertifiedConcept={props.onOpenCertifiedConcept}
            onOpenInGraph={props.onOpenInGraph}
            onStashPending={(payload) => actions.stashPendingMutation.mutate(payload)}
            onSetActiveEntityKey={loc.setActiveEntityKey}
            onSetDrawerTarget={loc.setDrawerTarget}
            onOpenMentionEditDrawer={loc.openMentionEditDrawer}
            onLinkExistingFromSelection={async (params) =>
              linkExistingMutation.mutateAsync(params).then(
                () => true,
                () => false,
              )
            }
          />
        </div>
      </SinglePageView>
      <AiConsentModal
        open={actions.consentRequired}
        confirming={actions.discoverMutation.isPending}
        onConsentOnce={() => actions.triggerDiscover({ oneTimeConsent: true })}
        onCancel={actions.dismissConsentRequired}
      />
      <DocumentConceptDrawers
        drawerTarget={loc.drawerTarget}
        setActiveEntityKey={loc.setActiveEntityKey}
        setActiveLineIndex={loc.setActiveLineIndex}
        setDrawerTarget={loc.setDrawerTarget}
        documentId={doc.id}
        documentRelativePath={doc.relative_path}
        documentContentHash={doc.content_hash}
        libraryName={libraryName}
        sourceTags={mentionModel.sourceTags}
        onSelectDocument={(targetDocId) => props.onSelectDocument?.(targetDocId)}
        onOpenCertifiedConcept={props.onOpenCertifiedConcept}
        onOpenPendingConcept={props.onOpenPendingConcept}
        onOpenInGraph={props.onOpenInGraph}
      />
    </div>
  );
}
