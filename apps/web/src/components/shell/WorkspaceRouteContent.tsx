import { EmptyLibraryState, LoadErrorState } from "@/components/shell/LibraryStateOverlay";
import { CertifiedConceptDetail } from "@/features/glossary/CertifiedConceptDetail";
import { GlossaryWorkspace } from "@/features/glossary/GlossaryWorkspace";
import { PendingConceptDetail } from "@/features/glossary/PendingConceptDetail";
import { ProposalsInboxView } from "@/features/governance";
import { GraphView } from "@/features/graph/GraphView";
import { SearchWorkbenchView } from "@/features/search";
import { SettingsLayout } from "@/features/settings/SettingsLayout";
import type { McpReturnFlow } from "@/features/settings/useMcpReturnFlow";
import { DocumentsView } from "@/features/sources/DocumentsView";
import {
  type AppRoute,
  glossaryRouteToScope,
  glossaryScopeToRoute,
  jumpToRoute,
} from "@/lib/router";
import type { SystemStatusResponse } from "@cheeses/shared";
import { Spin } from "antd";

export interface WorkspaceRouteContentProps {
  route: AppRoute;
  originRoute: AppRoute;
  libraryName: string;
  systemStatus?: SystemStatusResponse;
  isSingleUserMode?: boolean;
  loadErrorMessage: string | null;
  isLoading: boolean;
  isEmptyLibrary: boolean;
  isRebuilding: boolean;
  mcpReturn: McpReturnFlow;
  onRetryStatus: () => void;
  onRebuildIndex: () => void;
  onCreateConcept: () => void;
  onLibrarySwitched?: () => void;
  onNavigate: (next: AppRoute) => void;
  onConceptTitleResolved: (title: string) => void;
  onDocumentPathResolved: (path: string) => void;
  onDomainNameResolved: (name: string) => void;
}

function renderRouteView(props: WorkspaceRouteContentProps) {
  const { route, originRoute, libraryName, mcpReturn, onNavigate } = props;
  const openConcept = (conceptId: string) => {
    props.onConceptTitleResolved("");
    onNavigate({ view: "concept-detail", conceptId });
  };
  const openPending = (pendingKey: string) => {
    props.onConceptTitleResolved("");
    onNavigate({ view: "concept-pending", pendingKey });
  };
  const openDoc = (id: string, line?: number, from?: { id: string; name: string }) => {
    props.onDocumentPathResolved("");
    onNavigate({
      view: "source-detail",
      documentId: id,
      ...(line !== undefined ? { line } : {}),
      ...(from ? { fromConceptId: from.id, fromConceptName: from.name } : {}),
    });
  };
  const openDomain = (domainId: string) => {
    props.onDomainNameResolved("");
    onNavigate({ view: "glossary", domain: domainId });
  };

  const renderSearchView = (initialQuery?: string) => (
    <SearchWorkbenchView
      initialQuery={initialQuery}
      libraryName={libraryName}
      systemStatus={props.systemStatus}
      onOpenConcept={openConcept}
      onOpenPendingConcept={openPending}
      onOpenDocument={openDoc}
      onOpenZone={openDomain}
      onOpenSettings={(panel) => onNavigate({ view: "settings", panel })}
      onOpenPendingList={() => onNavigate({ view: "glossary", status: "pending" })}
      onOpenSources={() => onNavigate({ view: "sources" })}
    />
  );

  switch (route.view) {
    case "search":
      return renderSearchView(route.q);
    case "glossary":
      return (
        <GlossaryWorkspace
          initialScope={glossaryRouteToScope(route)}
          initialFilters={{
            status: route.status,
            tag: route.tag,
            groupBy: route.groupBy,
            q: route.q,
          }}
          onRouteSync={(next) => onNavigate(glossaryScopeToRoute(next))}
          onOpenCertified={openConcept}
          onOpenPending={openPending}
          onOpenCreateConcept={props.onCreateConcept}
          onOpenDocument={openDoc}
          onJumpTarget={(jump) => onNavigate(jumpToRoute(jump))}
          onDomainNameResolved={props.onDomainNameResolved}
          onGoSearch={() => onNavigate({ view: "search" })}
          onLibraryActivated={props.onLibrarySwitched}
        />
      );
    case "concept-pending":
      return (
        <PendingConceptDetail
          key={route.pendingKey}
          pendingKey={route.pendingKey}
          onConfirmed={openConcept}
          onRejected={() => onNavigate(originRoute)}
          onBackToOrigin={() => onNavigate(originRoute)}
          onOpenDocument={(id, line) => openDoc(id, line)}
          onTitleResolved={props.onConceptTitleResolved}
        />
      );
    case "concept-detail":
      return (
        <CertifiedConceptDetail
          key={route.conceptId}
          conceptId={route.conceptId}
          libraryName={libraryName}
          onOpenConcept={openConcept}
          onOpenPendingConcept={openPending}
          onOpenDocument={openDoc}
          onOpenInGraph={(conceptId) => onNavigate({ view: "graph", centerId: conceptId })}
          onOpenZone={openDomain}
          onBackToOrigin={() => onNavigate(originRoute)}
          onTitleResolved={props.onConceptTitleResolved}
        />
      );
    case "sources":
    case "source-detail":
      return (
        <DocumentsView
          selectedDocumentId={route.view === "source-detail" ? route.documentId : undefined}
          selectedDocumentLine={route.view === "source-detail" ? route.line : undefined}
          fromConceptId={route.view === "source-detail" ? route.fromConceptId : undefined}
          fromConceptName={route.view === "source-detail" ? route.fromConceptName : undefined}
          deepLinkDir={route.view === "sources" ? route.dir : undefined}
          libraryName={libraryName}
          onSelectDocument={(id, line) => openDoc(id, line)}
          onBackToOverview={() => onNavigate({ view: "sources" })}
          onOpenCertifiedConcept={openConcept}
          onOpenPendingConcept={openPending}
          onOpenInGraph={(conceptId) => onNavigate({ view: "graph", centerId: conceptId })}
          onDocumentPathResolved={props.onDocumentPathResolved}
          onOpenZone={openDomain}
          onOpenLogs={() => onNavigate({ view: "settings", panel: "logs" })}
          onReturnToMcpTest={mcpReturn.canReturnToMcp ? mcpReturn.returnToMcp : undefined}
          onGoToReview={() => onNavigate({ view: "glossary" })}
        />
      );
    case "graph":
      return (
        <GraphView
          centerId={route.centerId}
          relationType={route.relationType}
          libraryName={libraryName}
          onUpdateGraphRoute={({ centerId, relationType }) =>
            onNavigate({ view: "graph", centerId, relationType })
          }
          onOpenConcept={openConcept}
          onOpenDocument={openDoc}
          onGoToConcepts={() => onNavigate({ view: "glossary" })}
          onGoSearch={() => onNavigate({ view: "search" })}
          onLibraryActivated={props.onLibrarySwitched}
        />
      );
    case "settings":
      return (
        <SettingsLayout
          panel={route.panel}
          onPanelChange={(panel) => onNavigate({ view: "settings", panel })}
          onBackToGlossary={() => onNavigate({ view: "glossary" })}
          onOpenMcpPassageDocument={mcpReturn.openPassageDocument}
          pendingMcpReturn={mcpReturn.pendingReturn}
          onMcpReturnConsumed={mcpReturn.clearPendingReturn}
        />
      );
    case "governance":
      if (props.isSingleUserMode) {
        return renderSearchView();
      }
      return (
        <ProposalsInboxView
          initialTab={route.tab}
          onOpenConcept={openConcept}
          onTabChange={(tab) => onNavigate({ view: "governance", tab })}
        />
      );
  }
}

/** 工作区主路由内容分发（拆自 `AppWorkspace`，保持单函数 ≤ 150 行）。 */
export function WorkspaceRouteContent(props: WorkspaceRouteContentProps) {
  if (props.loadErrorMessage) {
    return (
      <LoadErrorState
        message={props.loadErrorMessage}
        onRetry={props.onRetryStatus}
        onRebuildIndex={props.onRebuildIndex}
        isRebuilding={props.isRebuilding}
      />
    );
  }
  if (props.isLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spin />
      </div>
    );
  }
  if (props.isEmptyLibrary && (props.route.view === "glossary" || props.route.view === "search")) {
    return (
      <EmptyLibraryState
        onCreateConcept={props.onCreateConcept}
        onViewDocuments={() => props.onNavigate({ view: "sources" })}
      />
    );
  }
  return renderRouteView(props);
}
