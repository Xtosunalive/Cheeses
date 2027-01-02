import { AppSideNav } from "@/components/shell/AppSideNav";
import {
  MergedSubNavHostProvider,
  MergedSubNavPortal,
} from "@/components/shell/MergedSubNavContext";
import type { PrimarySection } from "@/lib/router";
import { Breadcrumb, Button, Layout, Menu, Tooltip, Typography, theme } from "antd";
import {
  ChevronDown,
  FolderOpen,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Sun,
} from "lucide-react";
import { useEffect, useState } from "react";
import { V316CaptureScene } from "./V316CaptureAndEmptyScenes";
import { V316NoWikilinkEmptyScene, V316PendingBatchScene } from "./V316EmptyAndPendingScenes";
import { V316McpOnboardingScene } from "./V316McpOnboardingScene";
import { V316ModelsProbeScene } from "./V316ModelsProbeScene";
import { V316SearchHomeScene } from "./V316SearchHomeScene";
import { V316WelcomeScene } from "./V316WelcomeScene";
import { DEMO_SETTINGS_ITEMS, type DemoScene } from "./v316-demo-data";

export interface V316PreviewWorkbenchProps {
  scene: DemoScene;
  isDark: boolean;
  onChangeScene: (scene: DemoScene) => void;
  onToggleTheme: () => void;
}

const VALID_SCENES: ReadonlySet<string> = new Set([
  "welcome",
  "search-home",
  "capture",
  "empty-concepts",
  "empty-graph",
  "pending-batch",
  "mcp",
  "mcp-token-modal",
  "models",
]);

export function parsePreviewQuery(search: string): { scene: DemoScene; isDark: boolean } {
  const params = new URLSearchParams(search);
  const rawScene = params.get("scene") ?? "welcome";
  const scene: DemoScene = VALID_SCENES.has(rawScene) ? (rawScene as DemoScene) : "welcome";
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

function resolveSection(scene: DemoScene): PrimarySection {
  if (scene === "empty-concepts" || scene === "pending-batch") return "glossary";
  if (scene === "empty-graph") return "graph";
  if (scene === "mcp" || scene === "mcp-token-modal" || scene === "models") return "settings";
  return "search";
}

function resolveBreadcrumbs(scene: DemoScene): readonly string[] {
  switch (scene) {
    case "search-home":
      return ["搜索"];
    case "capture":
      return ["搜索", "Redis 缓存雪崩"];
    case "empty-concepts":
      return ["概念库"];
    case "pending-batch":
      return ["概念库", "待确认概念"];
    case "empty-graph":
      return ["图谱"];
    case "mcp":
    case "mcp-token-modal":
      return ["设置", "AI 助手（MCP）"];
    case "models":
      return ["设置", "模型与索引"];
    default:
      return ["搜索"];
  }
}

function WorkbenchHeader({
  libraryLabel,
  breadcrumbs,
  sidebarCollapsed,
  isDark,
  showQuickSearch,
  onToggleSidebar,
  onOpenWelcome,
  onOpenSearch,
  onToggleTheme,
}: {
  libraryLabel: string;
  breadcrumbs: readonly string[];
  sidebarCollapsed: boolean;
  isDark: boolean;
  showQuickSearch: boolean;
  onToggleSidebar: () => void;
  onOpenWelcome: () => void;
  onOpenSearch: () => void;
  onToggleTheme: () => void;
}) {
  const { token } = theme.useToken();
  return (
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
            onClick={onToggleSidebar}
          />
        </Tooltip>
        <Button size="small" type="text" onClick={onOpenWelcome}>
          <span className="inline-flex items-center gap-1 font-medium">
            <span className="truncate">{libraryLabel}</span>
            <ChevronDown aria-hidden="true" style={{ color: token.colorTextTertiary }} />
          </span>
        </Button>
        <nav aria-label="面包屑导航" className="min-w-0 overflow-hidden">
          <Breadcrumb
            items={breadcrumbs.map((label, index) => ({
              key: `${label}-${index}`,
              title: (
                <Typography.Text
                  className={index === breadcrumbs.length - 1 ? "font-medium" : undefined}
                  ellipsis
                  style={{
                    color:
                      index === breadcrumbs.length - 1 ? token.colorText : token.colorTextSecondary,
                  }}
                >
                  {label}
                </Typography.Text>
              ),
            }))}
          />
        </nav>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {showQuickSearch ? (
          <Tooltip title="快捷搜索" trigger={["hover", "focus"]}>
            <Button
              type="text"
              size="middle"
              icon={<Search aria-hidden="true" />}
              aria-label="快捷搜索"
              onClick={onOpenSearch}
            />
          </Tooltip>
        ) : null}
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
  );
}

export function V316PreviewWorkbench({
  scene,
  isDark,
  onChangeScene,
  onToggleTheme,
}: V316PreviewWorkbenchProps) {
  const { token } = theme.useToken();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [subNavHostEl, setSubNavHostEl] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    syncPreviewQuery(scene, isDark);
  }, [scene, isDark]);

  if (scene === "welcome") {
    return (
      <V316WelcomeScene
        isDark={isDark}
        onToggleTheme={onToggleTheme}
        onOpenMyDirectory={() => onChangeScene("search-home")}
        onTryDemoLibrary={() => onChangeScene("search-home")}
      />
    );
  }

  const activeSection = resolveSection(scene);
  const breadcrumbs = resolveBreadcrumbs(scene);
  const isSettings = activeSection === "settings";
  const isUserVaultEmptyScene = scene === "empty-concepts" || scene === "empty-graph";
  const libraryLabel = isUserVaultEmptyScene ? "我的技术笔记" : "示例笔记";

  const handleSelectSection = (section: PrimarySection) => {
    if (section === "search") onChangeScene("search-home");
    else if (section === "glossary") onChangeScene("empty-concepts");
    else if (section === "graph") onChangeScene("empty-graph");
    else if (section === "settings") onChangeScene("models");
    else onChangeScene("search-home");
  };

  return (
    <MergedSubNavHostProvider hostEl={subNavHostEl} collapsed={sidebarCollapsed}>
      <Layout className="h-screen w-screen overflow-hidden">
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <AppSideNav
            activeSection={activeSection}
            onSelect={handleSelectSection}
            collapsed={sidebarCollapsed}
            resolvedDark={isDark}
            onBrandClick={() => onChangeScene("search-home")}
            onSubNavHostChange={setSubNavHostEl}
          />

          {isSettings ? (
            <MergedSubNavPortal fallback={null}>
              <div className="space-y-1">
                <div
                  className="micro px-3 pt-1 font-medium"
                  style={{ color: token.colorTextTertiary }}
                >
                  设置项
                </div>
                <Menu
                  mode="inline"
                  selectedKeys={[scene === "models" ? "models" : "mcp"]}
                  onClick={({ key }) => {
                    if (key === "models") onChangeScene("models");
                    if (key === "mcp") onChangeScene("mcp");
                  }}
                  style={{ borderInlineEnd: "none", background: "transparent" }}
                  items={DEMO_SETTINGS_ITEMS.map((item) => ({
                    key: item.key,
                    label: item.label,
                  }))}
                />
              </div>
            </MergedSubNavPortal>
          ) : null}

          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {!isUserVaultEmptyScene ? (
              <div
                className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-1.5"
                style={{
                  background: token.colorBgLayout,
                  borderBottom: `1px solid ${token.colorBorderSecondary}`,
                }}
                data-testid="demo-library-banner"
              >
                <Typography.Text style={{ color: token.colorTextSecondary }} className="micro">
                  当前正在浏览示例笔记
                </Typography.Text>
                <Button
                  size="small"
                  type="text"
                  icon={<FolderOpen aria-hidden="true" />}
                  onClick={() => onChangeScene("welcome")}
                >
                  切换为我的目录
                </Button>
              </div>
            ) : null}

            <WorkbenchHeader
              libraryLabel={libraryLabel}
              breadcrumbs={breadcrumbs}
              sidebarCollapsed={sidebarCollapsed}
              isDark={isDark}
              showQuickSearch={scene !== "search-home" && scene !== "capture"}
              onToggleSidebar={() => setSidebarCollapsed((prev) => !prev)}
              onOpenWelcome={() => onChangeScene("welcome")}
              onOpenSearch={() => onChangeScene("search-home")}
              onToggleTheme={onToggleTheme}
            />

            <Layout.Content className="min-h-0 min-w-0 flex-1 overflow-hidden">
              {scene === "search-home" ? (
                <V316SearchHomeScene
                  onRunQuery={() => onChangeScene("capture")}
                  onOpenMcpSetup={() => onChangeScene("mcp")}
                  onOpenModelsSetup={() => onChangeScene("models")}
                  onOpenPending={() => onChangeScene("pending-batch")}
                />
              ) : scene === "capture" ? (
                <V316CaptureScene
                  initialModalOpen
                  onBackToSearchHome={() => onChangeScene("search-home")}
                />
              ) : scene === "empty-concepts" ? (
                <V316NoWikilinkEmptyScene
                  variant="concepts"
                  onGoSearch={() => onChangeScene("search-home")}
                  onTryDemo={() => onChangeScene("search-home")}
                />
              ) : scene === "empty-graph" ? (
                <V316NoWikilinkEmptyScene
                  variant="graph"
                  onGoSearch={() => onChangeScene("search-home")}
                  onTryDemo={() => onChangeScene("search-home")}
                />
              ) : scene === "pending-batch" ? (
                <V316PendingBatchScene />
              ) : scene === "mcp" ? (
                <V316McpOnboardingScene initialTokenModalOpen={false} />
              ) : scene === "mcp-token-modal" ? (
                <V316McpOnboardingScene initialTokenModalOpen />
              ) : (
                <V316ModelsProbeScene />
              )}
            </Layout.Content>
          </div>
        </div>
      </Layout>
    </MergedSubNavHostProvider>
  );
}
