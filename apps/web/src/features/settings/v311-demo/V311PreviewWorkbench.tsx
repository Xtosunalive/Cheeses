import { Segmented, Tooltip, Typography, theme } from "antd";
import { BookOpen, FileText, Moon, Network, Search, Settings, Sun } from "lucide-react";
import { type ReactNode, useState } from "react";
import { V311ConceptDetailScene } from "./V311ConceptDetailScene";
import { V311ConceptListScene } from "./V311ConceptListScene";
import { V311McpSettingsScene } from "./V311McpSettingsScene";

export type V311PreviewScene = "concept-list" | "concept-detail" | "settings-mcp";

interface V311PreviewWorkbenchProps {
  readonly initialScene?: V311PreviewScene;
  readonly isDark: boolean;
  readonly onToggleDark: () => void;
}

const SCENE_OPTIONS: Array<{ label: string; value: V311PreviewScene }> = [
  { label: "概念列表", value: "concept-list" },
  { label: "概念详情", value: "concept-detail" },
  { label: "MCP 设置", value: "settings-mcp" },
];

const RAIL_ITEMS: Array<{ id: string; label: string; icon: ReactNode; scene?: V311PreviewScene }> =
  [
    { id: "search", label: "搜索", icon: <Search /> },
    { id: "sources", label: "数据源", icon: <FileText />, scene: "concept-list" },
    { id: "glossary", label: "概念库", icon: <BookOpen />, scene: "concept-list" },
    { id: "graph", label: "图谱", icon: <Network /> },
  ];

export function V311PreviewWorkbench({
  initialScene = "concept-list",
  isDark,
  onToggleDark,
}: V311PreviewWorkbenchProps) {
  const { token } = theme.useToken();
  const [scene, setScene] = useState<V311PreviewScene>(initialScene);
  const activeRailId = scene === "settings-mcp" ? "settings" : "glossary";
  const pageTitle = scene === "settings-mcp" ? "MCP 设置" : "概念库";

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ backgroundColor: token.colorBgLayout, color: token.colorText }}
    >
      <header
        className="flex h-12 shrink-0 items-center justify-between gap-3 px-4"
        style={{
          backgroundColor: token.colorBgContainer,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Typography.Title level={5} style={{ margin: 0 }}>
          {pageTitle}
        </Typography.Title>

        <Segmented
          value={scene}
          options={SCENE_OPTIONS}
          onChange={(val) => setScene(val as V311PreviewScene)}
        />

        <Tooltip title={isDark ? "切换浅色主题" : "切换深色主题"}>
          <button
            type="button"
            aria-label={isDark ? "切换浅色主题" : "切换深色主题"}
            onClick={onToggleDark}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent transition-colors"
            style={{ color: token.colorTextSecondary }}
          >
            {isDark ? <Sun /> : <Moon />}
          </button>
        </Tooltip>
      </header>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside
          aria-label="主导航"
          className="flex w-12 shrink-0 flex-col items-center gap-1.5 py-2.5"
          style={{
            backgroundColor: token.colorBgLayout,
            borderRight: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          {RAIL_ITEMS.map((item) => {
            const active = item.id === activeRailId;
            return (
              <Tooltip key={item.id} title={item.label} placement="right">
                <button
                  type="button"
                  aria-label={item.label}
                  onClick={() => {
                    if (item.scene) setScene(item.scene);
                  }}
                  className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-md border-0 transition-colors"
                  style={{
                    backgroundColor: active ? token.colorFillSecondary : "transparent",
                    color: active ? token.colorPrimary : token.colorTextSecondary,
                  }}
                >
                  {item.icon}
                </button>
              </Tooltip>
            );
          })}
          <div className="mt-auto">
            <Tooltip title="设置" placement="right">
              <button
                type="button"
                aria-label="设置"
                onClick={() => setScene("settings-mcp")}
                className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-md border-0 transition-colors"
                style={{
                  backgroundColor:
                    activeRailId === "settings" ? token.colorFillSecondary : "transparent",
                  color:
                    activeRailId === "settings" ? token.colorPrimary : token.colorTextSecondary,
                }}
              >
                <Settings />
              </button>
            </Tooltip>
          </div>
        </aside>

        {scene === "concept-list" ? <V311ConceptListScene /> : null}
        {scene === "concept-detail" ? <V311ConceptDetailScene /> : null}
        {scene === "settings-mcp" ? <V311McpSettingsScene /> : null}
      </div>
    </div>
  );
}
