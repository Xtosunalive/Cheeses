import { AuthGate } from "@/components/shell/AuthGate";
import { type PreviewScene, V38PreviewWorkbench } from "@/features/search";
import { buildAppTheme } from "@/lib/antd-theme";
import { AuthProvider } from "@/lib/auth-context";
import { useTheme } from "@/lib/theme";
import { ToastApiBinding } from "@/lib/toast";
import { App as AntApp, ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import { MotionConfig } from "motion/react";
import { useMemo, useState } from "react";
import { AppWorkspace } from "./AppWorkspace";

function readPreviewParams(): {
  active: boolean;
  scene: PreviewScene;
  forcedTheme?: "light" | "dark";
} {
  if (typeof window === "undefined") return { active: false, scene: "search" };
  const params = new URLSearchParams(window.location.search);
  const active = params.get("preview") === "v38";
  const rawScene = params.get("scene");
  const scene: PreviewScene =
    rawScene === "cleanup" || rawScene === "settings-ai" || rawScene === "settings-mcp"
      ? rawScene
      : "search";
  const rawTheme = params.get("theme");
  const forcedTheme = rawTheme === "dark" || rawTheme === "light" ? rawTheme : undefined;
  return { active, scene, forcedTheme };
}

/**
 * App 组合根。⚠️ 结构约定（QA P0 回归修复）：`<AntApp>` 由本组件自身渲染且 `main.tsx`
 * 不包外层，故消费 AntApp 上下文（`AntApp.useApp()`）的 hook 一律下沉到内层
 * `AppWorkspace`，严禁上移回 `App` 组件体；`useTheme` 为组件内 useState，全树仅此一处。
 */
export function App() {
  const { mode: themeMode, resolvedDark, cycleTheme } = useTheme();
  const preview = useMemo(() => readPreviewParams(), []);
  const [previewDark, setPreviewDark] = useState(() =>
    preview.forcedTheme ? preview.forcedTheme === "dark" : resolvedDark,
  );
  const effectiveDark = preview.active ? previewDark : resolvedDark;
  const appTheme = useMemo(() => buildAppTheme(effectiveDark), [effectiveDark]);

  return (
    <ConfigProvider locale={zhCN} theme={appTheme}>
      <MotionConfig reducedMotion="user">
        <AntApp className="h-full w-full">
          <ToastApiBinding />
          {preview.active ? (
            <V38PreviewWorkbench
              initialScene={preview.scene}
              isDark={effectiveDark}
              onToggleDark={() => setPreviewDark((prev) => !prev)}
            />
          ) : (
            <AuthProvider>
              <AuthGate>
                <AppWorkspace
                  themeMode={themeMode}
                  resolvedDark={resolvedDark}
                  onToggleTheme={cycleTheme}
                />
              </AuthGate>
            </AuthProvider>
          )}
        </AntApp>
      </MotionConfig>
    </ConfigProvider>
  );
}
