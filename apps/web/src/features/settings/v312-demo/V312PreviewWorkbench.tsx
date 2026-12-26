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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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

export interface V312PreviewWorkbenchProps {
  readonly initialScene?: V312PreviewScene;
  readonly isDark: boolean;
  readonly onToggleDark: () => void;
}

const PRIMARY_RAIL_ITEMS = [
  { key: "search", label: "搜索", icon: <Search /> },
  { key: "sources", label: "数据源", icon: <FileText /> },
  { key: "glossary", label: "概念库", icon: <BookOpen /> },
  { key: "graph", label: "图谱", icon: <Network /> },
] as const;

function resolveInitialTab(scene: V312PreviewScene): V312SettingsTab {
  if (scene === "settings-models") return "models";
  if (scene === "settings-privacy") return "privacy";
  return "mcp";
}

function buildFallbackReturnContext(): V312ReturnContext {
  return {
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
}

export function V312PreviewWorkbench({
  initialScene = "settings-mcp",
  isDark,
  onToggleDark,
}: V312PreviewWorkbenchProps) {
  const { token } = theme.useToken();
  const mainRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollRestoreRef = useRef<number | null>(null);

  const [scene, setScene] = useState<V312PreviewScene>(initialScene);
  const [activeTab, setActiveTab] = useState<V312SettingsTab>(() =>
    resolveInitialTab(initialScene),
  );
  const [navCollapsed, setNavCollapsed] = useState(false);

  const [queryInput, setQueryInput] = useState("混合检索");
  const [submittedQuery, setSubmittedQuery] = useState("混合检索");
  const [mode, setMode] = useState<V312TestMode>("passage");
  const [detailLevel, setDetailLevel] = useState<V312PassageDetailLevel>("key_points");
  const [focusedPassageId, setFocusedPassageId] = useState<string | null>(null);
  const [returnContext, setReturnContext] = useState<V312ReturnContext>(buildFallbackReturnContext);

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
    if (next === "settings-mcp") setActiveTab("mcp");
    else if (next === "settings-models") setActiveTab("models");
    else if (next === "settings-privacy") setActiveTab("privacy");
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

  const currentSectionTitle = useMemo(() => {
    if (scene === "doc-return") return "文档原文";
    const found = V312_SETTINGS_NAV.find((item) => item.key === activeTab);
    return found ? `设置 · ${found.label}` : "设置";
  }, [activeTab, scene]);

  const segmentedValue: V312PreviewScene =
    scene === "doc-return"
      ? "doc-return"
      : activeTab === "models"
        ? "settings-models"
        : activeTab === "privacy"
          ? "settings-privacy"
          : "settings-mcp";

  const renderMainContent = () => {
    if (scene === "doc-return") {
      return <V312DocumentReturnScene context={returnContext} onReturnToMcp={handleReturnToMcp} />;
    }
    if (activeTab === "models") return <V312ModelsScene />;
    if (activeTab === "privacy") return <V312PrivacyScene />;
    if (activeTab === "mcp") {
      return (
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
      );
    }
    const label = V312_SETTINGS_NAV.find((item) => item.key === activeTab)?.label ?? "设置";
    return <V312SimplePlaceholderScene title={label} />;
  };

  return (
    <div
      className="flex h-screen w-screen flex-col overflow-hidden"
      style={{ backgroundColor: token.colorBgLayout }}
      data-testid="v312-preview-workbench"
    >
      <header
        className="flex h-12 shrink-0 items-center justify-between gap-3 px-4"
        style={{
          backgroundColor: token.colorBgContainer,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Typography.Text strong className="min-w-0 truncate">
          {currentSectionTitle}
        </Typography.Text>

        <Segmented
          value={segmentedValue}
          onChange={handleSegmentedChange}
          options={[
            { label: "MCP", value: "settings-mcp" },
            { label: "模型与索引", value: "settings-models" },
            { label: "隐私保护", value: "settings-privacy" },
            { label: "文档原文", value: "doc-return" },
          ]}
        />

        <Tooltip title={isDark ? "切换浅色主题" : "切换深色主题"}>
          <Button
            type="text"
            icon={isDark ? <Sun /> : <Moon />}
            aria-label={isDark ? "切换浅色主题" : "切换深色主题"}
            onClick={onToggleDark}
          />
        </Tooltip>
      </header>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside
          className="flex w-12 shrink-0 flex-col items-center justify-between py-3"
          style={{
            backgroundColor: token.colorBgLayout,
            borderRight: `1px solid ${token.colorBorderSecondary}`,
          }}
          aria-label="主导航"
        >
          <div className="flex flex-col items-center gap-2">
            {PRIMARY_RAIL_ITEMS.map((item) => (
              <Tooltip key={item.key} title={item.label} placement="right">
                <Button
                  type="text"
                  icon={item.icon}
                  aria-label={item.label}
                  onClick={handleReturnToMcp}
                />
              </Tooltip>
            ))}
          </div>
          <Tooltip title="设置" placement="right">
            <Button
              type={scene !== "doc-return" ? "primary" : "text"}
              icon={<Settings />}
              aria-label="设置"
              onClick={() => handleSelectSettingsTab(activeTab)}
            />
          </Tooltip>
        </aside>

        {scene !== "doc-return" ? (
          <aside
            className="flex shrink-0 flex-col transition-all duration-150"
            style={{
              width: navCollapsed ? 48 : 196,
              backgroundColor: token.colorBgLayout,
              borderRight: `1px solid ${token.colorBorderSecondary}`,
            }}
            aria-label="设置导航"
          >
            <div className="flex items-center justify-end p-2">
              <Tooltip title={navCollapsed ? "展开设置导航" : "收起设置导航"} placement="right">
                <Button
                  type="text"
                  size="small"
                  icon={navCollapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
                  aria-label={navCollapsed ? "展开设置导航" : "收起设置导航"}
                  onClick={() => setNavCollapsed((prev) => !prev)}
                />
              </Tooltip>
            </div>
            {!navCollapsed ? (
              <Menu
                mode="inline"
                selectedKeys={[activeTab]}
                onClick={({ key }) => handleSelectSettingsTab(key as V312SettingsTab)}
                items={V312_SETTINGS_NAV.map((item) => ({ key: item.key, label: item.label }))}
                style={{ backgroundColor: "transparent", borderInlineEnd: "none" }}
              />
            ) : null}
          </aside>
        ) : null}

        <main
          ref={mainRef}
          className="min-h-0 flex-1 overflow-y-auto p-6"
          style={{ backgroundColor: token.colorBgLayout }}
        >
          <div className="mx-auto w-full max-w-4xl">{renderMainContent()}</div>
        </main>
      </div>
    </div>
  );
}
