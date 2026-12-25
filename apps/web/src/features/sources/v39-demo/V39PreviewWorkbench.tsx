import { Drawer, Segmented, Tooltip, Typography, theme } from "antd";
import { BookOpen, FileText, Moon, Network, Search, Settings, Sun } from "lucide-react";
import { type ReactNode, useState } from "react";
import { V39CleanupScene } from "./V39CleanupScene";
import { V39L0PrefillScene } from "./V39L0PrefillScene";
import { V39RichDocScene } from "./V39RichDocScene";

export type V39PreviewScene = "rich-doc" | "l0-prefill" | "cleanup";

export interface V39PreviewWorkbenchProps {
  initialScene?: V39PreviewScene;
  isDark: boolean;
  onToggleDark: () => void;
}

const SCENE_OPTIONS: Array<{ label: string; value: V39PreviewScene }> = [
  { label: "富渲染阅读", value: "rich-doc" },
  { label: "L0 简介预填", value: "l0-prefill" },
  { label: "双链去噪与清旧", value: "cleanup" },
];

const RAIL_ITEMS: Array<{ id: string; label: string; icon: ReactNode; scene?: V39PreviewScene }> = [
  { id: "search", label: "搜索", icon: <Search /> },
  { id: "sources", label: "数据源", icon: <FileText />, scene: "rich-doc" },
  { id: "glossary", label: "概念库", icon: <BookOpen />, scene: "cleanup" },
  { id: "graph", label: "图谱", icon: <Network /> },
];

export function V39PreviewWorkbench({
  initialScene = "rich-doc",
  isDark,
  onToggleDark,
}: V39PreviewWorkbenchProps) {
  const { token } = theme.useToken();
  const [scene, setScene] = useState<V39PreviewScene>(initialScene);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectionDraft, setSelectionDraft] = useState<{
    selectedText: string;
    lineNo: number;
    l0: string | null;
  } | null>(null);

  const activeRailId =
    scene === "rich-doc" ? "sources" : scene === "cleanup" ? "glossary" : "glossary";

  const handleOpenCreateWithL0 = (selectedText: string, lineNo: number, l0: string | null) => {
    setSelectionDraft({ selectedText, lineNo, l0 });
    setDrawerOpen(true);
  };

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
        <Typography.Title level={5}>CHEZ v3.9 预览样稿</Typography.Title>

        <Segmented
          value={scene}
          options={SCENE_OPTIONS}
          onChange={(val) => setScene(val as V39PreviewScene)}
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
            const isActive = item.id === activeRailId;
            return (
              <Tooltip key={item.id} title={item.label} placement="right">
                <button
                  type="button"
                  aria-label={item.label}
                  onClick={() => {
                    if (item.scene) setScene(item.scene);
                  }}
                  className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border-0 transition-colors"
                  style={{
                    backgroundColor: isActive ? token.colorPrimaryBg : "transparent",
                    color: isActive ? token.colorPrimary : token.colorTextSecondary,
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
                className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent"
                style={{ color: token.colorTextSecondary }}
              >
                <Settings />
              </button>
            </Tooltip>
          </div>
        </aside>

        <main
          className="min-h-0 flex-1 overflow-y-auto p-5"
          style={{ backgroundColor: token.colorBgContainer }}
        >
          <div className="mx-auto max-w-6xl">
            {scene === "rich-doc" && (
              <V39RichDocScene onOpenCreateWithL0={handleOpenCreateWithL0} />
            )}
            {scene === "l0-prefill" && <V39L0PrefillScene />}
            {scene === "cleanup" && <V39CleanupScene />}
          </div>
        </main>
      </div>

      <Drawer
        title="划词新建概念（已预填 L0）"
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        width={520}
        destroyOnHidden
      >
        {selectionDraft && (
          <V39L0PrefillScene
            key={`${selectionDraft.selectedText}-${selectionDraft.lineNo}`}
            initialMode="selection-l0"
            initialName={selectionDraft.selectedText}
            initialLineNo={selectionDraft.lineNo}
            initialL0={selectionDraft.l0}
            hideModeSwitch
            onCancel={() => setDrawerOpen(false)}
          />
        )}
      </Drawer>
    </div>
  );
}
