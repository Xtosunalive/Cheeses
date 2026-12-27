import { Modal, Tooltip, Typography, theme } from "antd";
import { BookOpen, FileText, Inbox, Network, Search, Settings } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { V313ShellSubNav, buildBreadcrumbs } from "./V313ShellSubNav";
import { V313ShellTopBar } from "./V313ShellTopBar";
import { type V313PreviewScene, V313_PROPOSALS } from "./v313-demo-data";

export interface V313MergedShellProps {
  activeScene: V313PreviewScene;
  onSelectScene: (scene: V313PreviewScene) => void;
  activeDocId: string;
  onSelectDoc: (docId: string) => void;
  selectedDomain: string;
  onSelectDomain: (domainId: string) => void;
  isDark: boolean;
  onToggleDark: () => void;
  children: ReactNode;
}

type PrimaryNavId = "search" | "sources" | "glossary" | "graph" | "proposals";

const PRIMARY_NAV_ITEMS: ReadonlyArray<{ id: PrimaryNavId; label: string; icon: ReactNode }> = [
  { id: "search", label: "搜索", icon: <Search aria-hidden="true" /> },
  { id: "sources", label: "数据源", icon: <FileText aria-hidden="true" /> },
  { id: "glossary", label: "概念库", icon: <BookOpen aria-hidden="true" /> },
  { id: "graph", label: "图谱", icon: <Network aria-hidden="true" /> },
  { id: "proposals", label: "待办", icon: <Inbox aria-hidden="true" /> },
];

const SETTINGS_PAGES = [
  "模型与索引",
  "隐私保护",
  "MCP",
  "账号与组织",
  "备份与恢复",
  "运行日志",
] as const;

function ShellSidebar({
  collapsed,
  isDark,
  activeScene,
  activeDocId,
  selectedDomain,
  onSelectScene,
  onSelectDoc,
  onSelectDomain,
  onOpenSettings,
}: {
  collapsed: boolean;
  isDark: boolean;
  activeScene: V313PreviewScene;
  activeDocId: string;
  selectedDomain: string;
  onSelectScene: (scene: V313PreviewScene) => void;
  onSelectDoc: (docId: string) => void;
  onSelectDomain: (domainId: string) => void;
  onOpenSettings: () => void;
}) {
  const { token } = theme.useToken();
  const activePrimary: PrimaryNavId = activeScene === "reader" ? "sources" : activeScene;
  const hasSecondarySlot =
    !collapsed &&
    (activeScene === "sources" || activeScene === "reader" || activeScene === "glossary");

  return (
    <aside
      aria-label="主导航与二级导航"
      className={`flex h-full shrink-0 flex-col overflow-hidden transition-[width] duration-200 ease-out select-none ${collapsed ? "w-[60px]" : "w-[232px]"}`}
      style={{
        background: token.colorBgLayout,
        borderRight: `1px solid ${token.colorBorderSecondary}`,
      }}
    >
      <div className={`flex h-12 shrink-0 items-center ${collapsed ? "justify-center" : "px-4"}`}>
        <div className="flex items-center gap-2">
          <img
            src={isDark ? "/brand-logo.png" : "/brand-logo-dark.png"}
            alt="Cheeses"
            className="size-5 shrink-0 object-contain"
            draggable={false}
          />
          {!collapsed ? <Typography.Text strong>Cheeses</Typography.Text> : null}
        </div>
      </div>
      <nav aria-label="主导航" className="flex shrink-0 flex-col gap-1 px-2.5 py-1">
        {PRIMARY_NAV_ITEMS.map((item) => {
          const isActive = activePrimary === item.id;
          const button = (
            <button
              key={item.id}
              type="button"
              aria-label={item.label}
              aria-current={isActive ? "page" : undefined}
              onClick={() => onSelectScene(item.id)}
              className={`flex h-9 w-full cursor-pointer items-center rounded-md border-0 transition-colors ${collapsed ? "justify-center px-0" : "gap-2.5 px-2.5"}`}
              style={{
                background: isActive ? token.colorPrimary : "transparent",
                color: isActive ? token.colorBgContainer : token.colorTextSecondary,
              }}
            >
              <span className="flex shrink-0 items-center justify-center">{item.icon}</span>
              {!collapsed ? <span className="truncate font-medium">{item.label}</span> : null}
              {!collapsed && item.id === "proposals" ? (
                <span
                  className="micro ml-auto flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 tabular-nums"
                  style={{
                    background: isActive ? token.colorBgContainer : token.colorFillTertiary,
                    color: isActive ? token.colorPrimary : token.colorTextSecondary,
                  }}
                >
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ background: token.colorWarning }}
                  />
                  <span>{V313_PROPOSALS.length}</span>
                </span>
              ) : null}
            </button>
          );
          return collapsed ? (
            <Tooltip key={item.id} title={item.label} placement="right">
              {button}
            </Tooltip>
          ) : (
            button
          );
        })}
      </nav>
      {hasSecondarySlot ? (
        <V313ShellSubNav
          activeScene={activeScene}
          activeDocId={activeDocId}
          selectedDomain={selectedDomain}
          onSelectAllDocs={() => onSelectScene("sources")}
          onSelectDoc={onSelectDoc}
          onSelectDomain={onSelectDomain}
        />
      ) : (
        <div className="flex-1" />
      )}
      <div
        className="mt-auto flex shrink-0 flex-col gap-1 px-2.5 py-2.5"
        style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
      >
        <Tooltip title={collapsed ? "设置" : undefined} placement="right">
          <button
            type="button"
            aria-label="设置"
            onClick={onOpenSettings}
            className={`flex h-9 w-full cursor-pointer items-center rounded-md border-0 bg-transparent transition-colors ${collapsed ? "justify-center px-0" : "gap-2.5 px-2.5"}`}
            style={{ color: token.colorTextSecondary }}
          >
            <Settings aria-hidden="true" />
            {!collapsed ? <span>设置</span> : null}
          </button>
        </Tooltip>
        <Tooltip title={collapsed ? "林知远" : undefined} placement="right">
          <div
            className={`flex h-9 items-center rounded-md ${collapsed ? "justify-center px-0" : "gap-2.5 px-2.5"}`}
          >
            <span
              className="micro flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-medium"
              style={{ background: token.colorPrimary, color: token.colorBgContainer }}
            >
              林
            </span>
            {!collapsed ? <Typography.Text className="truncate">林知远</Typography.Text> : null}
          </div>
        </Tooltip>
      </div>
    </aside>
  );
}

export function V313MergedShell({
  activeScene,
  onSelectScene,
  activeDocId,
  onSelectDoc,
  selectedDomain,
  onSelectDomain,
  isDark,
  onToggleDark,
  children,
}: V313MergedShellProps) {
  const { token } = theme.useToken();
  const [collapsed, setCollapsed] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activeSettingsPage, setActiveSettingsPage] = useState<string>(SETTINGS_PAGES[0]);
  const [activeLibKey, setActiveLibKey] = useState("rd");

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        onSelectScene("search");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onSelectScene]);

  const breadcrumbs = useMemo(
    () => buildBreadcrumbs(activeScene, activeDocId, selectedDomain, onSelectScene),
    [activeScene, activeDocId, selectedDomain, onSelectScene],
  );

  return (
    <div
      className="flex h-screen w-screen overflow-hidden"
      style={{ background: token.colorBgContainer, color: token.colorText }}
    >
      <ShellSidebar
        collapsed={collapsed}
        isDark={isDark}
        activeScene={activeScene}
        activeDocId={activeDocId}
        selectedDomain={selectedDomain}
        onSelectScene={onSelectScene}
        onSelectDoc={onSelectDoc}
        onSelectDomain={onSelectDomain}
        onOpenSettings={() => setSettingsOpen(true)}
      />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <V313ShellTopBar
          collapsed={collapsed}
          onToggleCollapse={() => setCollapsed((prev) => !prev)}
          activeLibKey={activeLibKey}
          onSelectLib={setActiveLibKey}
          breadcrumbs={breadcrumbs}
          onOpenSearch={() => onSelectScene("search")}
          isDark={isDark}
          onToggleDark={onToggleDark}
        />
        <main className="min-h-0 flex-1 overflow-auto">{children}</main>
      </div>
      <Modal
        open={settingsOpen}
        onCancel={() => setSettingsOpen(false)}
        footer={null}
        title="工作区设置"
      >
        <div className="space-y-1.5">
          {SETTINGS_PAGES.map((page) => {
            const active = activeSettingsPage === page;
            return (
              <button
                key={page}
                type="button"
                onClick={() => setActiveSettingsPage(page)}
                className="flex w-full cursor-pointer items-center justify-between rounded-[8px] px-3 py-2 text-left transition-colors"
                style={{
                  background: active ? token.colorFillSecondary : token.colorBgContainer,
                  border: `1px solid ${active ? token.colorPrimary : token.colorBorderSecondary}`,
                  color: active ? token.colorPrimary : token.colorText,
                }}
              >
                <span className="font-medium">{page}</span>
              </button>
            );
          })}
        </div>
      </Modal>
    </div>
  );
}
