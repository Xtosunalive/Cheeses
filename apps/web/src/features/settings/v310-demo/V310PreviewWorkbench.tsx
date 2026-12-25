import { Segmented, Tooltip, Typography, theme } from "antd";
import { BookOpen, FileText, Moon, Network, Search, Settings, Sun } from "lucide-react";
import { type ReactNode, useState } from "react";
import { V310OndemandPrefillScene } from "./V310OndemandPrefillScene";
import { V310SearchSummaryScene } from "./V310SearchSummaryScene";
import { V310SettingsScene } from "./V310SettingsScene";

export type V310PreviewScene = "settings-models" | "ondemand-prefill" | "search-summary";

export interface V310PreviewWorkbenchProps {
  readonly initialScene?: V310PreviewScene;
  readonly isDark: boolean;
  readonly onToggleDark: () => void;
}

const SCENE_OPTIONS: Array<{ label: string; value: V310PreviewScene }> = [
  { label: "设置页瘦身（6 项）", value: "settings-models" },
  { label: "1A 按需 L0 预填", value: "ondemand-prefill" },
  { label: "搜索按需摘要", value: "search-summary" },
];

const RAIL_ITEMS: Array<{ id: string; label: string; icon: ReactNode; scene?: V310PreviewScene }> =
  [
    { id: "search", label: "搜索", icon: <Search />, scene: "search-summary" },
    { id: "sources", label: "数据源", icon: <FileText />, scene: "ondemand-prefill" },
    { id: "glossary", label: "概念库", icon: <BookOpen />, scene: "ondemand-prefill" },
    { id: "graph", label: "图谱", icon: <Network /> },
  ];

export function V310PreviewWorkbench({
  initialScene = "settings-models",
  isDark,
  onToggleDark,
}: V310PreviewWorkbenchProps) {
  const { token } = theme.useToken();
  const [scene, setScene] = useState<V310PreviewScene>(initialScene);
  const activeRailId =
    scene === "settings-models" ? "settings" : scene === "search-summary" ? "search" : "glossary";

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
          CHEZ v3.10 预览样稿
        </Typography.Title>

        <Segmented
          value={scene}
          options={SCENE_OPTIONS}
          onChange={(val) => setScene(val as V310PreviewScene)}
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
          aria-label="主导航示意"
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
                onClick={() => setScene("settings-models")}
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

        {scene === "settings-models" ? <V310SettingsScene /> : null}
        {scene === "ondemand-prefill" ? <V310OndemandPrefillScene /> : null}
        {scene === "search-summary" ? <V310SearchSummaryScene /> : null}
      </div>
    </div>
  );
}
