import { AppSideNav } from "@/components/shell/AppSideNav";
import { AppTopBar, type BreadcrumbItem } from "@/components/shell/AppTopBar";
import { EmptyLibraryState, LoadErrorState } from "@/components/shell/LibraryStateOverlay";
import { CertifiedConceptDetail } from "@/features/concepts/CertifiedConceptDetail";
import { ConceptsOverview } from "@/features/concepts/ConceptsOverview";
import { CreateConceptDialog } from "@/features/concepts/CreateConceptDialog";
import { PendingConceptDetail } from "@/features/concepts/PendingConceptDetail";
import { DocumentsView } from "@/features/documents/DocumentsView";
import { GraphView } from "@/features/graph/GraphView";
import { GlobalSearchModal, useGlobalSearchHotkey } from "@/features/search/GlobalSearchModal";
import { buildAppTheme } from "@/lib/antd-theme";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import {
  type PrimarySection,
  getPrimarySection,
  useHashRouter,
  useOriginRoute,
} from "@/lib/router";
import { summarizeRebuild } from "@/lib/scan-summary";
import { useTheme } from "@/lib/theme";
import { ToastApiBinding, toast } from "@/lib/toast";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App as AntApp, ConfigProvider, Layout, Spin } from "antd";
import zhCN from "antd/locale/zh_CN";
import { useCallback, useEffect, useMemo, useState } from "react";

export function App() {
  const queryClient = useQueryClient();
  const { mode: themeMode, resolvedDark, cycleTheme } = useTheme();
  const { route, navigate } = useHashRouter();

  const [actionErrorBanner, setActionErrorBanner] = useState<string | null>(null);
  const [createConceptOpen, setCreateConceptOpen] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [activeConceptTitle, setActiveConceptTitle] = useState<string>("");
  const [activeDocumentPath, setActiveDocumentPath] = useState<string>("");

  // ⌘K / Ctrl+K opens the floating aggregated search from any view (AC-R5-03).
  useGlobalSearchHotkey(useCallback(() => setGlobalSearchOpen(true), []));

  // Origin memory for `← 返回上一页` (AC-R5-04): the last non-detail route,
  // so back navigation restores the original list filters / document / focused graph.
  const originRoute = useOriginRoute(route);

  const statusQuery = useQuery({
    queryKey: queryKeys.systemStatus,
    queryFn: apiClient.getSystemStatus,
  });

  // 手动扫盘已收口进顶栏同步胶囊（ADR-037）；App 仅保留 rebuild 供 LoadErrorState 兜底。
  const rebuildMutation = useMutation({
    mutationKey: ["library", "rebuild"],
    mutationFn: apiClient.rebuildIndex,
    onSuccess: async (res) => {
      setActionErrorBanner(null);
      const summary = summarizeRebuild(res);
      if (summary.level === "warning") {
        toast.warning(summary.text);
      } else {
        toast.info(summary.text);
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
        // 顶栏面包屑仅展示文件所在目录层级，不重复显示文件名称（正文标题已直显）
        const dirSegments = segments.length > 1 ? segments.slice(0, -1) : [];
        if (dirSegments.length === 0) {
          return [{ label: "文档库", onClick: () => navigate({ view: "documents" }) }];
        }
        return [
          { label: "文档库", onClick: () => navigate({ view: "documents" }) },
          ...dirSegments.map((seg) => ({ label: seg })),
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
          <Spin />
        </div>
      );
    }

    if (isEmptyLibrary && route.view === "concepts") {
      return (
        <EmptyLibraryState
          onCreateConcept={() => setCreateConceptOpen(true)}
          onViewDocuments={() => navigate({ view: "documents" })}
        />
      );
    }

    switch (route.view) {
      case "concepts":
        return (
          <ConceptsOverview
            initialFilters={{
              status: route.status,
              tag: route.tag,
              groupBy: route.groupBy,
              q: route.q,
            }}
            onFiltersChange={(filters) =>
              navigate({
                view: "concepts",
                status: filters.status,
                tag: filters.tag || undefined,
                groupBy: filters.groupBy !== "flat" ? filters.groupBy : undefined,
                q: filters.q.trim() || undefined,
              })
            }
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
            onRejected={() => navigate(originRoute)}
            onBackToOrigin={() => navigate(originRoute)}
            onOpenDocument={(documentId, lineNo) => {
              setActiveDocumentPath("");
              navigate({ view: "document-detail", documentId, line: lineNo });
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
            onOpenDocument={(documentId, lineNo, fromConcept) => {
              setActiveDocumentPath("");
              navigate({
                view: "document-detail",
                documentId,
                line: lineNo,
                fromConceptId: fromConcept?.id,
                fromConceptName: fromConcept?.name,
              });
            }}
            onOpenInGraph={(conceptId) => navigate({ view: "graph", centerId: conceptId })}
            onBackToOrigin={() => navigate(originRoute)}
            onTitleResolved={setActiveConceptTitle}
          />
        );

      case "documents":
      case "document-detail":
        return (
          <DocumentsView
            selectedDocumentId={route.view === "document-detail" ? route.documentId : undefined}
            selectedDocumentLine={route.view === "document-detail" ? route.line : undefined}
            fromConceptId={route.view === "document-detail" ? route.fromConceptId : undefined}
            fromConceptName={route.view === "document-detail" ? route.fromConceptName : undefined}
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
            onOpenDocument={(documentId, lineNo, fromConcept) => {
              setActiveDocumentPath("");
              navigate({
                view: "document-detail",
                documentId,
                line: lineNo,
                fromConceptId: fromConcept?.id,
                fromConceptName: fromConcept?.name,
              });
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
        {/* Toast facade binding (ADR-037): themed top-right auto-dismiss notifications */}
        <ToastApiBinding />
        <Layout className="h-screen w-screen overflow-hidden">
          <AppTopBar
            libraryName={libraryName || undefined}
            breadcrumbs={breadcrumbs}
            onBrandClick={() => navigate({ view: "concepts" })}
            onOpenGlobalSearch={() => setGlobalSearchOpen(true)}
            themeMode={themeMode}
            resolvedDark={resolvedDark}
            onToggleTheme={cycleTheme}
          />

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

          <div className="flex min-h-0 flex-1 overflow-hidden">
            <AppSideNav activeSection={activeSection} onSelect={handleSelectSection} />
            <Layout.Content className="min-h-0 min-w-0 flex-1 overflow-hidden">
              {renderMainContent()}
            </Layout.Content>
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

          <GlobalSearchModal
            open={globalSearchOpen}
            onClose={() => setGlobalSearchOpen(false)}
            onNavigate={navigate}
          />
        </Layout>
      </AntApp>
    </ConfigProvider>
  );
}
