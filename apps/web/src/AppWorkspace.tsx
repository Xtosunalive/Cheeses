import { AppSideNav } from "@/components/shell/AppSideNav";
import { AppTopBar, type BreadcrumbItem } from "@/components/shell/AppTopBar";
import { DemoLibraryBanner } from "@/components/shell/DemoLibraryBanner";
import { MergedSubNavHostProvider } from "@/components/shell/MergedSubNavContext";
import { RemoteChangesNotifier } from "@/components/shell/RemoteChangesBanner";
import { WelcomePage } from "@/components/shell/WelcomePage";
import { WorkspaceRouteContent } from "@/components/shell/WorkspaceRouteContent";
import { CreateConceptDialog } from "@/features/glossary/CreateConceptDialog";
import { useGovernancePendingCount } from "@/features/governance";
import { GlobalSearchModal, useGlobalSearchHotkey } from "@/features/search";
import { settingsPanelTitle } from "@/features/settings/SettingsLayout";
import { useMcpReturnFlow } from "@/features/settings/useMcpReturnFlow";
import { useLibraryRebuild } from "@/features/sources/useLibraryRebuild";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { getExpectedLibraryId } from "@/lib/api-client-core";
import { useOptionalAuth } from "@/lib/auth-context";
import { queryKeys } from "@/lib/query-keys";
import {
  type AppRoute,
  type PrimarySection,
  buildRouteBreadcrumbs,
  getPrimarySection,
  primarySectionToRoute,
  useHashRouter,
  useOriginRoute,
} from "@/lib/router";
import type { ThemeMode } from "@/lib/theme";
import {
  hasDirtySessions,
  installBeforeUnloadGuard,
  useUnsavedExitGuard,
} from "@/lib/unsaved-guard";
import type { SystemStatusResponse } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Alert, Layout, Spin, theme } from "antd";
import { useCallback, useEffect, useMemo, useState } from "react";

function deriveSystemState(
  data: SystemStatusResponse | undefined,
  isError: boolean,
  error: unknown,
) {
  const libraryName = data?.library_name ?? "";
  const loadErrorMessage = isError
    ? error instanceof ApiClientError
      ? error.message
      : "无法获取知识库状态，请检查服务是否可用。"
    : (data?.load_error ?? null);
  const c = data?.counts;
  const isEmptyLibrary = Boolean(
    c && c.docs === 0 && c.concepts === 0 && c.pending_concepts === 0 && c.invalid_concepts === 0,
  );
  return { libraryName, loadErrorMessage, isEmptyLibrary };
}

function WorkspaceStatusLoading() {
  const { token } = theme.useToken();
  return (
    <div
      className="flex h-screen w-screen items-center justify-center"
      style={{ background: token.colorBgLayout }}
      data-testid="workspace-status-loading"
    >
      <Spin />
    </div>
  );
}

function WorkspaceErrorBanner({
  message,
  onDismiss,
}: {
  message: string | null;
  onDismiss: () => void;
}) {
  if (!message) return null;
  return (
    <div className="shrink-0" data-testid="global-error-banner">
      <Alert banner type="error" showIcon closable title={message} onClose={onDismiss} />
    </div>
  );
}

export function AppWorkspace({
  themeMode,
  resolvedDark,
  onToggleTheme,
}: {
  themeMode: ThemeMode;
  resolvedDark: boolean;
  onToggleTheme: () => void;
}) {
  const { guardRoute, confirmLeaveThrough } = useUnsavedExitGuard();
  const { route, navigate: rawNavigate } = useHashRouter({
    onExternalHashChange: (_nextRoute, commit) => {
      if (!hasDirtySessions()) return false;
      confirmLeaveThrough(commit);
      return true;
    },
  });
  const navigate = useCallback(
    (next: AppRoute) => guardRoute(rawNavigate, next),
    [guardRoute, rawNavigate],
  );

  useEffect(() => installBeforeUnloadGuard(), []);
  const [libraryGeneration, setLibraryGeneration] = useState(0);
  const [manageLibrariesRequest, setManageLibrariesRequest] = useState(0);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [subNavHostEl, setSubNavHostEl] = useState<HTMLDivElement | null>(null);
  const [actionErrorBanner, setActionErrorBanner] = useState<string | null>(null);
  const [createConceptOpen, setCreateConceptOpen] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [activeConceptTitle, setActiveConceptTitle] = useState("");
  const [activeDocumentPath, setActiveDocumentPath] = useState("");
  const [activeDomainName, setActiveDomainName] = useState("");
  const mcpReturn = useMcpReturnFlow({
    route,
    libraryId: getExpectedLibraryId(),
    libraryGeneration,
    guardRoute,
    rawNavigate,
  });
  useGlobalSearchHotkey(useCallback(() => setGlobalSearchOpen(true), []));
  const originRoute = useOriginRoute(route);

  const statusQuery = useQuery({
    queryKey: queryKeys.systemStatus,
    queryFn: apiClient.getSystemStatus,
  });
  const auth = useOptionalAuth();
  const isSingleUserMode = auth?.status?.auth_mode === "disabled_local_only";
  const isWelcomeMode = statusQuery.data?.welcome_mode === true;
  const isDemoLibrary = statusQuery.data?.is_demo === true;
  const governancePendingCount = useGovernancePendingCount(
    !statusQuery.isLoading && !isWelcomeMode && !isSingleUserMode,
  );
  const rebuildMutation = useLibraryRebuild(setActionErrorBanner);

  useEffect(() => {
    if (isSingleUserMode && route.view === "governance") {
      rawNavigate({ view: "search" });
    }
  }, [isSingleUserMode, route.view, rawNavigate]);

  const handleSelectSection = useCallback(
    (section: PrimarySection) => navigate(primarySectionToRoute(section)),
    [navigate],
  );
  const handleLibrarySwitched = useCallback(() => {
    setLibraryGeneration((g) => g + 1);
    mcpReturn.reset();
    setActionErrorBanner(null);
    setCreateConceptOpen(false);
    setGlobalSearchOpen(false);
    setActiveConceptTitle("");
    setActiveDocumentPath("");
    setActiveDomainName("");
    rawNavigate({ view: "search" });
  }, [mcpReturn, rawNavigate]);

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
  const { libraryName, loadErrorMessage, isEmptyLibrary } = deriveSystemState(
    statusQuery.data,
    statusQuery.isError,
    statusQuery.error,
  );

  if (statusQuery.isLoading && !statusQuery.data && !statusQuery.isError) {
    return <WorkspaceStatusLoading />;
  }

  if (isWelcomeMode) {
    return (
      <WelcomePage
        isDark={resolvedDark}
        onToggleTheme={onToggleTheme}
        onActivated={handleLibrarySwitched}
      />
    );
  }

  return (
    <MergedSubNavHostProvider hostEl={subNavHostEl} collapsed={sidebarCollapsed}>
      <Layout className="h-screen w-screen overflow-hidden">
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <AppSideNav
            activeSection={getPrimarySection(route)}
            onSelect={handleSelectSection}
            collapsed={sidebarCollapsed}
            resolvedDark={resolvedDark}
            onBrandClick={() => navigate({ view: "search" })}
            governancePendingCount={governancePendingCount}
            onOpenGovernance={isSingleUserMode ? undefined : () => navigate({ view: "governance" })}
            onSubNavHostChange={setSubNavHostEl}
          />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {isDemoLibrary ? (
              <DemoLibraryBanner onSwitchToMyDir={() => setManageLibrariesRequest((n) => n + 1)} />
            ) : null}
            <AppTopBar
              libraryName={libraryName || undefined}
              onLibrarySwitched={handleLibrarySwitched}
              manageLibrariesRequest={manageLibrariesRequest}
              breadcrumbs={breadcrumbs}
              sidebarCollapsed={sidebarCollapsed}
              onToggleSidebar={() => setSidebarCollapsed((prev) => !prev)}
              onOpenGlobalSearch={() => setGlobalSearchOpen(true)}
              themeMode={themeMode}
              resolvedDark={resolvedDark}
              onToggleTheme={onToggleTheme}
            />
            {!statusQuery.isLoading && !isWelcomeMode ? (
              <RemoteChangesNotifier key={`remote-${libraryGeneration}`} />
            ) : null}
            <WorkspaceErrorBanner
              message={actionErrorBanner}
              onDismiss={() => setActionErrorBanner(null)}
            />
            <Layout.Content
              key={`workspace-${libraryGeneration}`}
              className="min-h-0 min-w-0 flex-1 overflow-hidden"
            >
              <WorkspaceRouteContent
                route={route}
                originRoute={originRoute}
                libraryName={libraryName}
                systemStatus={statusQuery.data}
                isSingleUserMode={isSingleUserMode}
                loadErrorMessage={loadErrorMessage}
                isLoading={statusQuery.isLoading}
                isEmptyLibrary={isEmptyLibrary}
                isRebuilding={rebuildMutation.isPending}
                mcpReturn={mcpReturn}
                onRetryStatus={() => void statusQuery.refetch()}
                onRebuildIndex={() => rebuildMutation.mutate()}
                onCreateConcept={() => setCreateConceptOpen(true)}
                onLibrarySwitched={handleLibrarySwitched}
                onNavigate={navigate}
                onConceptTitleResolved={setActiveConceptTitle}
                onDocumentPathResolved={setActiveDocumentPath}
                onDomainNameResolved={setActiveDomainName}
              />
            </Layout.Content>
          </div>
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
    </MergedSubNavHostProvider>
  );
}
