import { AppSideNav } from "@/components/shell/AppSideNav";
import {
  MergedSubNavHostProvider,
  MergedSubNavPortal,
} from "@/components/shell/MergedSubNavContext";
import { Breadcrumb, Button, Layout, Tooltip, Typography, theme } from "antd";
import { Moon, PanelLeftClose, PanelLeftOpen, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { V314ConceptDiffScene } from "./V314ConceptDiffScene";
import { V314InboxSyncScene } from "./V314InboxSyncScene";
import { V314SidebarTree } from "./V314SidebarTree";
import { V314SyncResultScene } from "./V314SyncResultScene";
import { DEMO_FAILED_ITEMS, DEMO_PENDING_DOCS, type DemoScene } from "./v314-demo-data";

export interface V314PreviewWorkbenchProps {
  scene: DemoScene;
  isDark: boolean;
  onChangeScene: (scene: DemoScene) => void;
  onToggleTheme: () => void;
}

export function parsePreviewQuery(search: string): { scene: DemoScene; isDark: boolean } {
  const params = new URLSearchParams(search);
  const rawScene = params.get("scene");
  const scene: DemoScene =
    rawScene === "result" || rawScene === "diff" || rawScene === "confirm" ? rawScene : "confirm";
  const isDark = params.get("theme") === "dark";
  return { scene, isDark };
}

function syncPreviewQuery(scene: DemoScene, isDark: boolean): void {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  params.set("scene", scene);
  params.set("theme", isDark ? "dark" : "light");
  const nextUrl = `${window.location.pathname}?${params.toString()}${window.location.hash}`;
  window.history.replaceState(null, "", nextUrl);
}

export function V314PreviewWorkbench({
  scene,
  isDark,
  onChangeScene,
  onToggleTheme,
}: V314PreviewWorkbenchProps) {
  const { token } = theme.useToken();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [subNavHostEl, setSubNavHostEl] = useState<HTMLDivElement | null>(null);
  const [selectedDirPath, setSelectedDirPath] = useState<string | null>("产品笔记");
  const [retriedId, setRetriedId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const retriedSuccess = retriedId !== null;
  const handleRetryItem = (id: string) => {
    if (retryingId !== null || retriedSuccess) return;
    setRetryingId(id);
    window.setTimeout(() => {
      setRetryingId(null);
      setRetriedId(id);
    }, 180);
  };
  const handleRetryFailed = () => {
    if (retriedSuccess) return;
    const first = DEMO_FAILED_ITEMS[0];
    if (first) handleRetryItem(first.id);
  };

  const docStatuses = new Map<string, "synced" | "drifted">();
  if (scene === "result") {
    for (const doc of DEMO_PENDING_DOCS) {
      docStatuses.set(doc.id, "synced");
    }
    if (!retriedSuccess) {
      docStatuses.set("doc-canary-log", "drifted");
    }
  }

  useEffect(() => {
    syncPreviewQuery(scene, isDark);
  }, [scene, isDark]);

  const activeSection = scene === "diff" ? "glossary" : "sources";
  const breadcrumbs =
    scene === "diff"
      ? [{ label: "概念库" }, { label: "增量校验规则" }]
      : [{ label: "数据源" }, { label: selectedDirPath ?? "全部文档" }];

  return (
    <MergedSubNavHostProvider hostEl={subNavHostEl} collapsed={sidebarCollapsed}>
      <Layout className="h-screen w-screen overflow-hidden">
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <AppSideNav
            activeSection={activeSection}
            onSelect={(section) => {
              if (section === "sources") onChangeScene("confirm");
              if (section === "glossary") onChangeScene("diff");
            }}
            collapsed={sidebarCollapsed}
            resolvedDark={isDark}
            onBrandClick={() => onChangeScene("confirm")}
            governancePendingCount={2}
            onOpenGovernance={() => onChangeScene("result")}
            onSubNavHostChange={setSubNavHostEl}
          />

          {scene !== "diff" ? (
            <MergedSubNavPortal fallback={null}>
              <V314SidebarTree
                selectedDirPath={selectedDirPath}
                onSelectDir={setSelectedDirPath}
                statusOverrides={docStatuses}
              />
            </MergedSubNavPortal>
          ) : null}

          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <Layout.Header
              className="flex shrink-0 items-center justify-between gap-3 select-none"
              style={{
                background: token.colorBgContainer,
                borderBottom: `1px solid ${token.colorBorderSecondary}`,
                padding: "0 12px",
              }}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <Tooltip title={sidebarCollapsed ? "展开侧栏" : "收起侧栏"}>
                  <Button
                    type="text"
                    size="middle"
                    icon={
                      sidebarCollapsed ? (
                        <PanelLeftOpen aria-hidden="true" />
                      ) : (
                        <PanelLeftClose aria-hidden="true" />
                      )
                    }
                    aria-label={sidebarCollapsed ? "展开侧栏" : "收起侧栏"}
                    onClick={() => setSidebarCollapsed((prev) => !prev)}
                  />
                </Tooltip>
                <nav aria-label="面包屑导航" className="min-w-0 overflow-hidden">
                  <Breadcrumb
                    items={breadcrumbs.map((crumb, index) => ({
                      key: `${crumb.label}-${index}`,
                      title: (
                        <Typography.Text
                          className={index === breadcrumbs.length - 1 ? "font-medium" : undefined}
                          ellipsis
                          style={{
                            color:
                              index === breadcrumbs.length - 1
                                ? token.colorText
                                : token.colorTextSecondary,
                          }}
                        >
                          {crumb.label}
                        </Typography.Text>
                      ),
                    }))}
                  />
                </nav>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <Tooltip title={isDark ? "切换浅色主题" : "切换深色主题"}>
                  <Button
                    type="text"
                    size="middle"
                    icon={isDark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
                    aria-label={isDark ? "切换浅色主题" : "切换深色主题"}
                    onClick={onToggleTheme}
                    data-testid="theme-switcher"
                  />
                </Tooltip>
              </div>
            </Layout.Header>

            <Layout.Content className="min-h-0 min-w-0 flex-1 overflow-hidden">
              {scene === "confirm" ? (
                <V314InboxSyncScene onSyncCompleted={() => onChangeScene("result")} />
              ) : scene === "result" ? (
                <V314SyncResultScene
                  retriedId={retriedId}
                  retryingId={retryingId}
                  onRetryItem={handleRetryItem}
                  onRetryFailed={handleRetryFailed}
                  onGoToReview={() => onChangeScene("diff")}
                />
              ) : (
                <V314ConceptDiffScene onBackToResult={() => onChangeScene("result")} />
              )}
            </Layout.Content>
          </div>
        </div>
      </Layout>
    </MergedSubNavHostProvider>
  );
}
