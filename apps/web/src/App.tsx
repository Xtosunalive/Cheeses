import { AppSideNav } from "@/components/shell/AppSideNav";
import { AppTopBar, type BreadcrumbItem } from "@/components/shell/AppTopBar";
import { AuthGate } from "@/components/shell/AuthGate";
import { EmptyLibraryState, LoadErrorState } from "@/components/shell/LibraryStateOverlay";
import { RemoteChangesNotifier } from "@/components/shell/RemoteChangesBanner";
import { CertifiedConceptDetail } from "@/features/glossary/CertifiedConceptDetail";
import { CreateConceptDialog } from "@/features/glossary/CreateConceptDialog";
import { GlossaryWorkspace } from "@/features/glossary/GlossaryWorkspace";
import { PendingConceptDetail } from "@/features/glossary/PendingConceptDetail";
import { ProposalsInboxView, useGovernancePendingCount } from "@/features/governance";
import { GraphView } from "@/features/graph/GraphView";
import { GlobalSearchModal, useGlobalSearchHotkey } from "@/features/search/GlobalSearchModal";
import { SettingsLayout, settingsPanelTitle } from "@/features/settings/SettingsLayout";
import { DocumentsView } from "@/features/sources/DocumentsView";
import { useLibraryRebuild } from "@/features/sources/useLibraryRebuild";
import { buildAppTheme } from "@/lib/antd-theme";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { AuthProvider } from "@/lib/auth-context";
import { queryKeys } from "@/lib/query-keys";
import {
  type PrimarySection,
  buildRouteBreadcrumbs,
  getPrimarySection,
  glossaryRouteToScope,
  glossaryScopeToRoute,
  jumpToRoute,
  useHashRouter,
  useOriginRoute,
} from "@/lib/router";
import { type ThemeMode, useTheme } from "@/lib/theme";
import { ToastApiBinding } from "@/lib/toast";
import {
  hasDirtySessions,
  installBeforeUnloadGuard,
  useUnsavedExitGuard,
} from "@/lib/unsaved-guard";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App as AntApp, ConfigProvider, Layout, Spin } from "antd";
import zhCN from "antd/locale/zh_CN";
import { MotionConfig } from "motion/react";
import { useCallback, useEffect, useMemo, useState } from "react";

/**
 * App 组合根。⚠️ 结构约定（QA P0 回归修复）：`<AntApp>` 由本组件自身渲染且 `main.tsx`
 * 不包外层，故消费 AntApp 上下文（`AntApp.useApp()`）的 hook 一律下沉到内层
 * `AppWorkspace`，严禁上移回 `App` 组件体；`useTheme` 为组件内 useState，全树仅此一处。
 */
export function App() {
  // useTheme 为组件内 useState（非外部 store），主题态经 props 下传 AppWorkspace
  const { mode: themeMode, resolvedDark, cycleTheme } = useTheme();
  const appTheme = useMemo(() => buildAppTheme(resolvedDark), [resolvedDark]);

  return (
    <ConfigProvider locale={zhCN} theme={appTheme}>
      <MotionConfig reducedMotion="user">
        <AntApp className="h-full w-full">
          {/* Toast facade binding (ADR-037): themed top-right auto-dismiss notifications */}
          <ToastApiBinding />
          <AuthProvider>
            <AuthGate>
              <AppWorkspace
                themeMode={themeMode}
                resolvedDark={resolvedDark}
                onToggleTheme={cycleTheme}
              />
            </AuthGate>
          </AuthProvider>
        </AntApp>
      </MotionConfig>
    </ConfigProvider>
  );
}

function AppWorkspace({
  themeMode,
  resolvedDark,
  onToggleTheme,
}: {
  themeMode: ThemeMode;
  resolvedDark: boolean;
  onToggleTheme: () => void;
}) {
  const queryClient = useQueryClient();
  const { guardRoute, confirmLeaveThrough } = useUnsavedExitGuard();
  const { route, navigate: rawNavigate } = useHashRouter({
    onExternalHashChange: (_nextRoute, commit) => {
      if (!hasDirtySessions()) return false;
      confirmLeaveThrough(commit);
      return true;
    },
  });

  // AC-R7-07 全出口未保存守卫单点包装（脏会话存在时先确认再放行单次跳转）。
  const navigate = useCallback(
    (next: Parameters<ReturnType<typeof useHashRouter>["navigate"]>[0]) =>
      guardRoute(rawNavigate, next),
    [guardRoute, rawNavigate],
  );

  // beforeunload 兜底：脏会话存在时阻止直接关闭 / 刷新丢稿
  useEffect(() => installBeforeUnloadGuard(), []);

  const [libraryGeneration, setLibraryGeneration] = useState(0);
  const [actionErrorBanner, setActionErrorBanner] = useState<string | null>(null);
  const [createConceptOpen, setCreateConceptOpen] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [activeConceptTitle, setActiveConceptTitle] = useState<string>("");
  const [activeDocumentPath, setActiveDocumentPath] = useState<string>("");
  const [activeDomainName, setActiveDomainName] = useState<string>("");

  // ⌘K / Ctrl+K opens the floating aggregated search from any view (AC-R5-03).
  useGlobalSearchHotkey(useCallback(() => setGlobalSearchOpen(true), []));

  // Origin memory for `← 返回上一页` (AC-R5-04)：记忆最近非详情路由以还原筛选态。
  const originRoute = useOriginRoute(route);

  const statusQuery = useQuery({
    queryKey: queryKeys.systemStatus,
    queryFn: apiClient.getSystemStatus,
  });
  const governancePendingCount = useGovernancePendingCount();

  // 手动扫盘已收口进设置页统一流水卡（ADR-054①）；App 仅保留 rebuild 供 LoadErrorState 兜底。
  const rebuildMutation = useLibraryRebuild(setActionErrorBanner);

  const openCertifiedConcept = useCallback(
    (conceptId: string) => {
      setActiveConceptTitle("");
      navigate({ view: "concept-detail", conceptId });
    },
    [navigate],
  );
  const openPendingConcept = useCallback(
    (pendingKey: string) => {
      setActiveConceptTitle("");
      navigate({ view: "concept-pending", pendingKey });
    },
    [navigate],
  );
  const openDocument = useCallback(
    (documentId: string, lineNo?: number, fromConcept?: { id: string; name: string }) => {
      setActiveDocumentPath("");
      navigate({
        view: "source-detail",
        documentId,
        ...(lineNo !== undefined ? { line: lineNo } : {}),
        ...(fromConcept
          ? { fromConceptId: fromConcept.id, fromConceptName: fromConcept.name }
          : {}),
      });
    },
    [navigate],
  );
  const openDomain = useCallback(
    (domainId: string) => {
      setActiveDomainName("");
      navigate({ view: "glossary", domain: domainId });
    },
    [navigate],
  );
  const handleSelectSection = useCallback(
    (section: PrimarySection) => {
      if (section === "glossary") navigate({ view: "glossary" });
      else if (section === "sources") navigate({ view: "sources" });
      else if (section === "settings") navigate({ view: "settings", panel: "models" });
      else navigate({ view: "graph" });
    },
    [navigate],
  );
  const handleLibrarySwitched = useCallback(() => {
    setLibraryGeneration((g) => g + 1);
    setActionErrorBanner(null);
    setCreateConceptOpen(false);
    setGlobalSearchOpen(false);
    setActiveConceptTitle("");
    setActiveDocumentPath("");
    setActiveDomainName("");
    rawNavigate({ view: "glossary" });
  }, [rawNavigate]);

  const breadcrumbs = useMemo<BreadcrumbItem[]>(
    () =>
      buildRouteBreadcrumbs({
        route,
        activeConceptTitle,
        activeDocumentPath,
        activeDomainName,
        settingsPanelLabel: route.view === "settings" ? settingsPanelTitle(route.panel) : "",
        navigate,
      }),
    [route, activeConceptTitle, activeDocumentPath, activeDomainName, navigate],
  );
  const statusData = statusQuery.data;
  const libraryName = statusData?.library_name ?? "";
  const loadErrorMessage = statusQuery.isError
    ? statusQuery.error instanceof ApiClientError
      ? statusQuery.error.message
      : "无法获取知识库状态，请检查服务是否可用。"
    : (statusData?.load_error ?? null);
  const counts = statusData?.counts;
  const isEmptyLibrary = Boolean(
    counts &&
      counts.docs === 0 &&
      counts.concepts === 0 &&
      counts.pending_concepts === 0 &&
      counts.invalid_concepts === 0,
  );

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

    if (isEmptyLibrary && route.view === "glossary") {
      return (
        <EmptyLibraryState
          onCreateConcept={() => setCreateConceptOpen(true)}
          onViewDocuments={() => navigate({ view: "sources" })}
        />
      );
    }

    switch (route.view) {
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
            onRouteSync={(next) => navigate(glossaryScopeToRoute(next))}
            onOpenCertified={openCertifiedConcept}
            onOpenPending={openPendingConcept}
            onOpenCreateConcept={() => setCreateConceptOpen(true)}
            onOpenDocument={openDocument}
            onJumpTarget={(jump) => navigate(jumpToRoute(jump))}
            onDomainNameResolved={setActiveDomainName}
          />
        );

      case "concept-pending":
        return (
          <PendingConceptDetail
            key={route.pendingKey}
            pendingKey={route.pendingKey}
            onConfirmed={openCertifiedConcept}
            onRejected={() => navigate(originRoute)}
            onBackToOrigin={() => navigate(originRoute)}
            onOpenDocument={(documentId, lineNo) => openDocument(documentId, lineNo)}
            onTitleResolved={setActiveConceptTitle}
          />
        );

      case "concept-detail":
        return (
          <CertifiedConceptDetail
            key={route.conceptId}
            conceptId={route.conceptId}
            libraryName={libraryName}
            onOpenConcept={openCertifiedConcept}
            onOpenPendingConcept={openPendingConcept}
            onOpenDocument={openDocument}
            onOpenInGraph={(conceptId) => navigate({ view: "graph", centerId: conceptId })}
            onOpenZone={openDomain}
            onBackToOrigin={() => navigate(originRoute)}
            onTitleResolved={setActiveConceptTitle}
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
            // 组卡头目录直达深链（ADR-068 ⑩）：无参数时行为零变化。
            deepLinkDir={route.view === "sources" ? route.dir : undefined}
            libraryName={libraryName}
            onSelectDocument={(documentId) => openDocument(documentId)}
            onBackToOverview={() => navigate({ view: "sources" })}
            onOpenCertifiedConcept={openCertifiedConcept}
            onOpenPendingConcept={openPendingConcept}
            onOpenInGraph={(conceptId) => navigate({ view: "graph", centerId: conceptId })}
            onDocumentPathResolved={setActiveDocumentPath}
            onOpenZone={openDomain}
            onOpenLogs={() => navigate({ view: "settings", panel: "logs" })}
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
            onOpenConcept={openCertifiedConcept}
            onOpenDocument={openDocument}
            onGoToConcepts={() => navigate({ view: "glossary" })}
          />
        );

      case "settings":
        return (
          <SettingsLayout
            panel={route.panel}
            onPanelChange={(panel) => navigate({ view: "settings", panel })}
            onBackToGlossary={() => navigate({ view: "glossary" })}
          />
        );

      case "governance":
        return (
          <ProposalsInboxView
            initialTab={route.tab}
            onOpenConcept={openCertifiedConcept}
            onTabChange={(tab) => navigate({ view: "governance", tab })}
          />
        );
    }
  };

  return (
    <Layout className="h-screen w-screen overflow-hidden">
      <AppTopBar
        libraryName={libraryName || undefined}
        onLibrarySwitched={handleLibrarySwitched}
        breadcrumbs={breadcrumbs}
        onBrandClick={() => navigate({ view: "glossary" })}
        onOpenGlobalSearch={() => setGlobalSearchOpen(true)}
        governancePendingCount={governancePendingCount}
        onOpenGovernance={() => navigate({ view: "governance" })}
        themeMode={themeMode}
        resolvedDark={resolvedDark}
        onToggleTheme={onToggleTheme}
      />

      <RemoteChangesNotifier key={libraryGeneration} />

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
        <AppSideNav activeSection={getPrimarySection(route)} onSelect={handleSelectSection} />
        <Layout.Content key={libraryGeneration} className="min-h-0 min-w-0 flex-1 overflow-hidden">
          {renderMainContent()}
        </Layout.Content>
      </div>

      <CreateConceptDialog
        open={createConceptOpen}
        onClose={() => setCreateConceptOpen(false)}
        onCreated={(conceptId) => {
          setCreateConceptOpen(false);
          openCertifiedConcept(conceptId);
        }}
      />

      <GlobalSearchModal
        open={globalSearchOpen}
        onClose={() => setGlobalSearchOpen(false)}
        onNavigate={navigate}
      />
    </Layout>
  );
}
