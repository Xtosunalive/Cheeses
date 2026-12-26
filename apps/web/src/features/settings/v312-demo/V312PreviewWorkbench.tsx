import { Button, Menu, Modal, Segmented, Tooltip, Typography, theme } from "antd";
import {
  BookOpen,
  FileText,
  Moon,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  Sun,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { V312McpSettingsScene } from "./V312McpSettingsScene";
import {
  V312DocumentReturnScene,
  V312ModelsScene,
  V312PrivacyScene,
  V312SimplePlaceholderScene,
} from "./V312SettingsOtherScenes";
import {
  type V312DemoPassageHit,
  type V312PassageDetailLevel,
  type V312PreviewScene,
  type V312ReturnContext,
  type V312SettingsTab,
  type V312TestMode,
  V312_SETTINGS_NAV,
} from "./v312-demo-data";

const SCENE_OPTIONS = [
  { label: "MCP", value: "settings-mcp" },
  { label: "模型与索引", value: "settings-models" },
  { label: "隐私保护", value: "settings-privacy" },
  { label: "文档原文", value: "doc-return" },
];

const PRIMARY_RAIL_ITEMS = [
  { key: "search", label: "搜索", icon: <Search /> },
  { key: "sources", label: "数据源", icon: <FileText /> },
  { key: "glossary", label: "概念库", icon: <BookOpen /> },
  { key: "graph", label: "图谱", icon: <Network /> },
] as const;

const SCENE_TO_TAB: Partial<Record<V312PreviewScene, V312SettingsTab>> = {
  "settings-mcp": "mcp",
  "settings-models": "models",
  "settings-privacy": "privacy",
};

const FALLBACK_RETURN_CONTEXT: V312ReturnContext = {
  queryInput: "混合检索",
  submittedQuery: "混合检索",
  mode: "passage",
  detailLevel: "key_points",
  targetPassageId: "",
  documentId: "doc-hybrid-retrieval",
  documentTitle: "混合检索与重排管线设计",
  startLine: 11,
  endLine: 14,
  scrollTop: 0,
};

interface TopBarProps {
  readonly title: string;
  readonly segmentedValue: V312PreviewScene;
  readonly isDark: boolean;
  readonly onSegmentedChange: (value: string | number) => void;
  readonly onToggleDark: () => void;
}

function PreviewTopBar({
  title,
  segmentedValue,
  isDark,
  onSegmentedChange,
  onToggleDark,
}: TopBarProps) {
  const { token } = theme.useToken();
  const themeLabel = isDark ? "切换浅色主题" : "切换深色主题";
  return (
    <header
      className="flex h-12 shrink-0 items-center justify-between gap-3 px-4"
      style={{
        backgroundColor: token.colorBgContainer,
        borderBottom: `1px solid ${token.colorBorderSecondary}`,
      }}
    >
      <Typography.Text strong className="min-w-0 truncate">
        {title}
      </Typography.Text>
      <Segmented value={segmentedValue} onChange={onSegmentedChange} options={SCENE_OPTIONS} />
      <Tooltip title={themeLabel}>
        <Button
          type="text"
          icon={isDark ? <Sun /> : <Moon />}
          aria-label={themeLabel}
          onClick={onToggleDark}
        />
      </Tooltip>
    </header>
  );
}

interface SidebarProps {
  readonly inSettings: boolean;
  readonly activeTab: V312SettingsTab;
  readonly navCollapsed: boolean;
  readonly onReturnToMcp: () => void;
  readonly onSelectTab: (tab: V312SettingsTab) => void;
  readonly onToggleCollapsed: () => void;
}

function PreviewSidebar({
  inSettings,
  activeTab,
  navCollapsed,
  onReturnToMcp,
  onSelectTab,
  onToggleCollapsed,
}: SidebarProps) {
  const { token } = theme.useToken();
  const railStyle = {
    backgroundColor: token.colorBgLayout,
    borderRight: `1px solid ${token.colorBorderSecondary}`,
  };
  const toggleLabel = navCollapsed ? "展开设置导航" : "收起设置导航";
  return (
    <>
      <aside
        className="flex w-12 shrink-0 flex-col items-center justify-between py-3"
        style={railStyle}
        aria-label="主导航"
      >
        <div className="flex flex-col items-center gap-2">
          {PRIMARY_RAIL_ITEMS.map((item) => (
            <Tooltip key={item.key} title={item.label} placement="right">
              <Button
                type="text"
                icon={item.icon}
                aria-label={item.label}
                onClick={onReturnToMcp}
              />
            </Tooltip>
          ))}
        </div>
        <Tooltip title="设置" placement="right">
          <Button
            type={inSettings ? "primary" : "text"}
            icon={<Settings />}
            aria-label="设置"
            onClick={() => onSelectTab(activeTab)}
          />
        </Tooltip>
      </aside>
      {inSettings ? (
        <aside
          className="flex shrink-0 flex-col transition-all duration-150"
          style={{ ...railStyle, width: navCollapsed ? 48 : 196 }}
          aria-label="设置导航"
        >
          <div className="flex items-center justify-end p-2">
            <Tooltip title={toggleLabel} placement="right">
              <Button
                type="text"
                size="small"
                icon={navCollapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
                aria-label={toggleLabel}
                onClick={onToggleCollapsed}
              />
            </Tooltip>
          </div>
          {!navCollapsed ? (
            <Menu
              mode="inline"
              selectedKeys={[activeTab]}
              onClick={({ key }) => onSelectTab(key as V312SettingsTab)}
              items={V312_SETTINGS_NAV.map((item) => ({ key: item.key, label: item.label }))}
              style={{ backgroundColor: "transparent", borderInlineEnd: "none" }}
            />
          ) : null}
        </aside>
      ) : null}
    </>
  );
}

export function V312PreviewWorkbench({
  initialScene = "settings-mcp",
  isDark,
  onToggleDark,
}: {
  readonly initialScene?: V312PreviewScene;
  readonly isDark: boolean;
  readonly onToggleDark: () => void;
}) {
  const { token } = theme.useToken();
  const mainRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollRestoreRef = useRef<number | null>(null);

  const [scene, setScene] = useState<V312PreviewScene>(initialScene);
  const [activeTab, setActiveTab] = useState<V312SettingsTab>(
    () => SCENE_TO_TAB[initialScene] ?? "mcp",
  );
  const [navCollapsed, setNavCollapsed] = useState(false);

  const [queryInput, setQueryInput] = useState("混合检索");
  const [submittedQuery, setSubmittedQuery] = useState("混合检索");
  const [mode, setMode] = useState<V312TestMode>("passage");
  const [detailLevel, setDetailLevel] = useState<V312PassageDetailLevel>("key_points");
  const [focusedPassageId, setFocusedPassageId] = useState<string | null>(null);
  const [returnContext, setReturnContext] = useState<V312ReturnContext>(FALLBACK_RETURN_CONTEXT);

  useEffect(() => {
    if (scene !== "settings-mcp" || pendingScrollRestoreRef.current === null) return;
    const targetTop = pendingScrollRestoreRef.current;
    pendingScrollRestoreRef.current = null;
    window.requestAnimationFrame(() => {
      if (mainRef.current) mainRef.current.scrollTop = targetTop;
    });
  }, [scene]);

  const handleSegmentedChange = useCallback((value: string | number) => {
    const next = value as V312PreviewScene;
    setScene(next);
    const nextTab = SCENE_TO_TAB[next];
    if (nextTab) setActiveTab(nextTab);
  }, []);

  const handleSelectSettingsTab = useCallback((tab: V312SettingsTab) => {
    setActiveTab(tab);
    if (tab === "models") setScene("settings-models");
    else if (tab === "privacy") setScene("settings-privacy");
    else setScene("settings-mcp");
  }, []);

  const handleOpenPassageDocument = useCallback(
    (hit: V312DemoPassageHit, hasDirDraft = false) => {
      const proceed = () => {
        const scrollTop = mainRef.current?.scrollTop ?? 0;
        setFocusedPassageId(hit.passageId);
        setReturnContext({
          queryInput,
          submittedQuery,
          mode,
          detailLevel,
          targetPassageId: hit.passageId,
          documentId: hit.documentId,
          documentTitle: hit.documentTitle,
          startLine: hit.startLine,
          endLine: hit.endLine,
          scrollTop,
        });
        setScene("doc-return");
      };

      if (hasDirDraft) {
        Modal.confirm({
          title: "目录配置有未保存修改",
          content: "离开当前设置页将丢失未保存的目录草稿，是否继续查看原文？",
          okText: "继续查看",
          cancelText: "取消",
          onOk: proceed,
        });
        return;
      }
      proceed();
    },
    [detailLevel, mode, queryInput, submittedQuery],
  );

  const handleReturnToMcp = useCallback(() => {
    pendingScrollRestoreRef.current = returnContext.scrollTop;
    setActiveTab("mcp");
    setScene("settings-mcp");
  }, [returnContext.scrollTop]);

  const activeLabel = V312_SETTINGS_NAV.find((item) => item.key === activeTab)?.label;
  const currentSectionTitle =
    scene === "doc-return" ? "文档原文" : activeLabel ? `设置 · ${activeLabel}` : "设置";
  const segmentedValue: V312PreviewScene =
    scene === "doc-return"
      ? "doc-return"
      : activeTab === "models"
        ? "settings-models"
        : activeTab === "privacy"
          ? "settings-privacy"
          : "settings-mcp";

  return (
    <div
      className="flex h-screen w-screen flex-col overflow-hidden"
      style={{ backgroundColor: token.colorBgLayout }}
      data-testid="v312-preview-workbench"
    >
      <PreviewTopBar
        title={currentSectionTitle}
        segmentedValue={segmentedValue}
        isDark={isDark}
        onSegmentedChange={handleSegmentedChange}
        onToggleDark={onToggleDark}
      />
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <PreviewSidebar
          inSettings={scene !== "doc-return"}
          activeTab={activeTab}
          navCollapsed={navCollapsed}
          onReturnToMcp={handleReturnToMcp}
          onSelectTab={handleSelectSettingsTab}
          onToggleCollapsed={() => setNavCollapsed((prev) => !prev)}
        />
        <main
          ref={mainRef}
          className="min-h-0 flex-1 overflow-y-auto p-6"
          style={{ backgroundColor: token.colorBgLayout }}
        >
          <div className="mx-auto w-full max-w-4xl">
            {scene === "doc-return" ? (
              <V312DocumentReturnScene context={returnContext} onReturnToMcp={handleReturnToMcp} />
            ) : activeTab === "models" ? (
              <V312ModelsScene />
            ) : activeTab === "privacy" ? (
              <V312PrivacyScene />
            ) : activeTab === "mcp" ? (
              <V312McpSettingsScene
                queryInput={queryInput}
                submittedQuery={submittedQuery}
                mode={mode}
                detailLevel={detailLevel}
                focusedPassageId={focusedPassageId}
                onQueryInputChange={setQueryInput}
                onModeChange={setMode}
                onDetailLevelChange={setDetailLevel}
                onSubmitQuery={() => setSubmittedQuery(queryInput)}
                onOpenPassageDocument={handleOpenPassageDocument}
              />
            ) : (
              <V312SimplePlaceholderScene title={activeLabel ?? "设置"} />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
