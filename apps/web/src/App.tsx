import { AppTopBar, type BreadcrumbItem } from "@/components/shell/AppTopBar";
import {
  CleanupNoticeBanner,
  type CleanupNoticeData,
} from "@/components/shell/CleanupNoticeBanner";
import { EmptyLibraryState, LoadErrorState } from "@/components/shell/LibraryStateOverlay";
import { NavRail } from "@/components/shell/NavRail";
import { CertifiedConceptDetail } from "@/features/concepts/CertifiedConceptDetail";
import { ConceptsOverview } from "@/features/concepts/ConceptsOverview";
import { CreateConceptDialog } from "@/features/concepts/CreateConceptDialog";
import { PendingConceptDetail } from "@/features/concepts/PendingConceptDetail";
import { DocumentsView } from "@/features/documents/DocumentsView";
import { RegisterDocumentDialog } from "@/features/documents/RegisterDocumentDialog";
import { GraphView } from "@/features/graph/GraphView";
import { buildAppTheme } from "@/lib/antd-theme";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { type PrimarySection, getPrimarySection, useHashRouter } from "@/lib/router";
import { useTheme } from "@/lib/theme";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App as AntApp, ConfigProvider, Spin } from "antd";
import zhCN from "antd/locale/zh_CN";
import { useCallback, useEffect, useMemo, useState } from "react";

export function App() {
  const queryClient = useQueryClient();
  const { mode: themeMode, resolvedDark, cycleTheme } = useTheme();
  const { route, navigate } = useHashRouter();

  const [cleanupNotice, setCleanupNotice] = useState<CleanupNoticeData | null>(null);
  const [actionErrorBanner, setActionErrorBanner] = useState<string | null>(null);
  const [createConceptOpen, setCreateConceptOpen] = useState(false);
  const [registerDocumentOpen, setRegisterDocumentOpen] = useState(false);
  const [activeConceptTitle, setActiveConceptTitle] = useState<string>("");
  const [activeDocumentPath, setActiveDocumentPath] = useState<string>("");

  const statusQuery = useQuery({
    queryKey: queryKeys.systemStatus,
    queryFn: apiClient.getSystemStatus,
  });

  // Auto-dismiss stale scan/rebuild banners as soon as any subsequent business write succeeds
  // (e.g. saving, confirming, rejecting, creating concepts/relations, or acknowledging documents).
  useEffect(() => {
    const unsubscribe = queryClient.getMutationCache().subscribe((event) => {
      if (event.type === "updated" && event.action.type === "success") {
        const rootKey = event.mutation.options.mutationKey?.[0];
        if (rootKey !== "library") {
          setCleanupNotice(null);
        }
      }
    });
    return unsubscribe;
  }, [queryClient]);

  const scanMutation = useMutation({
    mutationKey: ["library", "scan"],
    mutationFn: apiClient.scanLibrary,
    onSuccess: async (res) => {
      setActionErrorBanner(null);
      if (
        res.auto_removed_docs.length > 0 ||
        res.auto_removed_concepts.length > 0 ||
        res.auto_moved_docs.length > 0 ||
        res.auto_cleaned_relations.length > 0
      ) {
        setCleanupNotice({
          autoRemovedDocs: res.auto_removed_docs,
          autoRemovedConcepts: res.auto_removed_concepts,
          autoMovedDocs: res.auto_moved_docs,
          autoCleanedRelations: res.auto_cleaned_relations,
        });
      } else {
        setCleanupNotice({
          autoRemovedDocs: [],
          autoRemovedConcepts: [],
          autoMovedDocs: [],
          autoCleanedRelations: [],
          summaryText: `扫描完成：检查 ${res.scanned_docs} 篇普通文档，待确认概念 ${res.pending_count} 项`,
        });
      }
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      setActionErrorBanner(err instanceof ApiClientError ? err.message : "扫描目录失败，请重试。");
    },
  });

  const rebuildMutation = useMutation({
    mutationKey: ["library", "rebuild"],
    mutationFn: apiClient.rebuildIndex,
    onSuccess: async (res) => {
      setActionErrorBanner(null);
      if (res.auto_removed_concepts.length > 0 || res.auto_cleaned_relations.length > 0) {
        setCleanupNotice({
          autoRemovedDocs: [],
          autoRemovedConcepts: res.auto_removed_concepts,
          autoCleanedRelations: res.auto_cleaned_relations,
        });
      } else {
        setCleanupNotice({
          autoRemovedDocs: [],
          autoRemovedConcepts: [],
          autoCleanedRelations: [],
          summaryText: `索引重建完成：已加载 ${res.concepts_count} 个概念、${res.relations_count} 条关系、${res.documents_count} 篇普通文档`,
        });
      }
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      setActionErrorBanner(err instanceof ApiClientError ? err.message : "重建索引失败，请重试。");
    },
  });

  const handleSelectSection = useCallback(
    (section: PrimarySection) => {
      if (section === "concepts") {
        navigate({ view: "concepts" });
      } else if (section === "documents") {
        navigate({ view: "documents" });
      } else {
        navigate({ view: "graph" });
      }
    },
    [navigate],
  );

  const activeSection = getPrimarySection(route);

  const breadcrumbs = useMemo<BreadcrumbItem[]>(() => {
    switch (route.view) {
      case "concepts":
        return [{ label: "概念库" }];
      case "concept-detail":
        return [
          { label: "概念库", onClick: () => navigate({ view: "concepts" }) },
          { label: activeConceptTitle || "概念详情" },
        ];
      case "concept-pending":
        return [
          { label: "概念库", onClick: () => navigate({ view: "concepts" }) },
          { label: activeConceptTitle || route.pendingKey },
        ];
      case "documents":
        return [{ label: "文档库" }];
      case "document-detail": {
        const segments = activeDocumentPath ? activeDocumentPath.split("/").filter(Boolean) : [];
        if (segments.length === 0) {
          return [
            { label: "文档库", onClick: () => navigate({ view: "documents" }) },
            { label: "文档详情" },
          ];
        }
        return [
          { label: "文档库", onClick: () => navigate({ view: "documents" }) },
          ...segments.map((seg) => ({ label: seg })),
        ];
      }
      case "graph":
        return [{ label: "图谱" }];
    }
  }, [route, activeConceptTitle, activeDocumentPath, navigate]);

  const statusData = statusQuery.data;
  const libraryName = statusData?.library_name ?? "";
  const loadErrorMessage = statusQuery.isError
    ? statusQuery.error instanceof ApiClientError
      ? statusQuery.error.message
      : "无法获取知识库状态，请检查服务是否可用。"
    : (statusData?.load_error ?? null);

  const counts = statusData?.counts;
  const isEmptyLibrary =
    Boolean(counts) &&
    counts!.docs === 0 &&
    counts!.concepts === 0 &&
    counts!.pending_concepts === 0 &&
    counts!.invalid_concepts === 0;

  const renderMainContent = () => {
    if (loadErrorMessage) {
      return (
        <LoadErrorState
          message={loadErrorMessage}
          onRetry={() => {
            void statusQuery.refetch();
          }}
          onRebuildIndex={() => rebuildMutation.mutate()}
          isRebuilding={rebuildMutation.isPending}
        />
      );
    }

    if (statusQuery.isLoading) {
      return (
        <div className="flex h-full items-center justify-center">
          <Spin description="正在加载知识库..." />
        </div>
      );
    }

    if (isEmptyLibrary && route.view === "concepts") {
      return (
        <EmptyLibraryState
          onImportDocument={() => setRegisterDocumentOpen(true)}
          onCreateConcept={() => setCreateConceptOpen(true)}
        />
      );
    }

    switch (route.view) {
      case "concepts":
        return (
          <ConceptsOverview
            onOpenCertified={(conceptId) => {
              setActiveConceptTitle("");
              navigate({ view: "concept-detail", conceptId });
            }}
            onOpenPending={(pendingKey) => {
              setActiveConceptTitle("");
              navigate({ view: "concept-pending", pendingKey });
            }}
            onOpenCreateConcept={() => setCreateConceptOpen(true)}
          />
        );

      case "concept-pending":
        return (
          <PendingConceptDetail
            pendingKey={route.pendingKey}
            onConfirmed={(conceptId) => {
              setActiveConceptTitle("");
              navigate({ view: "concept-detail", conceptId });
            }}
            onRejected={() => navigate({ view: "concepts" })}
            onOpenDocument={(documentId) => {
              setActiveDocumentPath("");
              navigate({ view: "document-detail", documentId });
            }}
            onTitleResolved={setActiveConceptTitle}
          />
        );

      case "concept-detail":
        return (
          <CertifiedConceptDetail
            conceptId={route.conceptId}
            libraryName={libraryName}
            onOpenConcept={(conceptId) => {
              setActiveConceptTitle("");
              navigate({ view: "concept-detail", conceptId });
            }}
            onOpenDocument={(documentId) => {
              setActiveDocumentPath("");
              navigate({ view: "document-detail", documentId });
            }}
            onOpenInGraph={(conceptId) => navigate({ view: "graph", centerId: conceptId })}
            onBackToList={() => navigate({ view: "concepts" })}
            onTitleResolved={setActiveConceptTitle}
          />
        );

      case "documents":
      case "document-detail":
        return (
          <DocumentsView
            selectedDocumentId={route.view === "document-detail" ? route.documentId : undefined}
            libraryName={libraryName}
            onSelectDocument={(documentId) => {
              setActiveDocumentPath("");
              navigate({ view: "document-detail", documentId });
            }}
            onBackToOverview={() => navigate({ view: "documents" })}
            onOpenCertifiedConcept={(conceptId) => {
              setActiveConceptTitle("");
              navigate({ view: "concept-detail", conceptId });
            }}
            onOpenPendingConcept={(pendingKey) => {
              setActiveConceptTitle("");
              navigate({ view: "concept-pending", pendingKey });
            }}
            onOpenInGraph={(conceptId) => navigate({ view: "graph", centerId: conceptId })}
            onOpenRegisterDialog={() => setRegisterDocumentOpen(true)}
            onDocumentPathResolved={setActiveDocumentPath}
          />
        );

      case "graph":
        return (
          <GraphView
            centerId={route.centerId}
            relationType={route.relationType}
            libraryName={libraryName}
            onUpdateGraphRoute={({ centerId, relationType }) =>
              navigate({ view: "graph", centerId, relationType })
            }
            onOpenConcept={(conceptId) => {
              setActiveConceptTitle("");
              navigate({ view: "concept-detail", conceptId });
            }}
            onOpenDocument={(documentId) => {
              setActiveDocumentPath("");
              navigate({ view: "document-detail", documentId });
            }}
            onGoToConcepts={() => navigate({ view: "concepts" })}
          />
        );
    }
  };

  const appTheme = useMemo(() => buildAppTheme(resolvedDark), [resolvedDark]);

  return (
    <ConfigProvider locale={zhCN} theme={appTheme}>
      <AntApp className="h-full w-full">
        <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--surface-canvas)] text-[var(--text-primary)]">
          <AppTopBar
            libraryName={libraryName || undefined}
            breadcrumbs={breadcrumbs}
            onBrandClick={() => navigate({ view: "concepts" })}
            onScanLibrary={() => scanMutation.mutate()}
            onRebuildIndex={() => rebuildMutation.mutate()}
            isScanning={scanMutation.isPending}
            isRebuilding={rebuildMutation.isPending}
            themeMode={themeMode}
            resolvedDark={resolvedDark}
            onToggleTheme={cycleTheme}
          />

          <CleanupNoticeBanner notice={cleanupNotice} onDismiss={() => setCleanupNotice(null)} />

          {actionErrorBanner ? (
            <div className="shrink-0" data-testid="global-error-banner">
              <Alert
                banner
                type="error"
                showIcon
                closable
                title={actionErrorBanner}
                onClose={() => setActionErrorBanner(null)}
              />
            </div>
          ) : null}

          <div className="flex flex-1 min-h-0 overflow-hidden">
            <NavRail
              activeSection={activeSection}
              onSelect={handleSelectSection}
              pendingCount={counts?.pending_concepts ?? 0}
              driftedCount={counts?.drifted_docs ?? 0}
            />
            <main className="flex-1 min-w-0 min-h-0 overflow-hidden">{renderMainContent()}</main>
          </div>

          <CreateConceptDialog
            open={createConceptOpen}
            onClose={() => setCreateConceptOpen(false)}
            onCreated={(conceptId) => {
              setCreateConceptOpen(false);
              setActiveConceptTitle("");
              navigate({ view: "concept-detail", conceptId });
            }}
          />

          <RegisterDocumentDialog
            open={registerDocumentOpen}
            onClose={() => setRegisterDocumentOpen(false)}
            onRegistered={(documentId) => {
              setRegisterDocumentOpen(false);
              setActiveDocumentPath("");
              navigate({ view: "document-detail", documentId });
            }}
          />
        </div>
      </AntApp>
    </ConfigProvider>
  );
}
