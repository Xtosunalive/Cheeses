import { AuthGate } from "@/components/shell/AuthGate";
import { type V312PreviewScene, V312PreviewWorkbench } from "@/features/settings/v312-demo";
import { buildAppTheme } from "@/lib/antd-theme";
import { AuthProvider } from "@/lib/auth-context";
import { useTheme } from "@/lib/theme";
import { ToastApiBinding } from "@/lib/toast";
import { App as AntApp, ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import { MotionConfig } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { AppWorkspace } from "./AppWorkspace";

interface PreviewQueryConfig {
  readonly enabled: boolean;
  readonly scene: V312PreviewScene;
  readonly themeOverride: "dark" | "light" | null;
}

function readPreviewConfig(): PreviewQueryConfig {
  if (typeof window === "undefined") {
    return { enabled: false, scene: "settings-mcp", themeOverride: null };
  }
  const params = new URLSearchParams(window.location.search);
  const enabled = params.get("preview") === "v3.12";
  const rawScene = params.get("scene");
  const scene: V312PreviewScene =
    rawScene === "settings-models" ||
    rawScene === "settings-privacy" ||
    rawScene === "doc-return" ||
    rawScene === "settings-mcp"
      ? rawScene
      : "settings-mcp";
  const rawTheme = params.get("theme");
  const themeOverride = rawTheme === "dark" || rawTheme === "light" ? rawTheme : null;
  return { enabled, scene, themeOverride };
}

/**
 * App 组合根。⚠️ 结构约定（QA P0 回归修复）：`<AntApp>` 由本组件自身渲染且 `main.tsx`
 * 不包外层，故消费 AntApp 上下文（`AntApp.useApp()`）的 hook 一律下沉到内层
 * `AppWorkspace`，严禁上移回 `App` 组件体；`useTheme` 为组件内 useState，全树仅此一处。
 */
export function App() {
  const { mode: themeMode, resolvedDark, cycleTheme } = useTheme();
  const preview = useMemo(() => readPreviewConfig(), []);
  const [previewDark, setPreviewDark] = useState<boolean>(() =>
    preview.themeOverride ? preview.themeOverride === "dark" : resolvedDark,
  );

  const effectiveDark = preview.enabled ? previewDark : resolvedDark;

  useEffect(() => {
    if (!preview.enabled) return;
    document.documentElement.classList.toggle("dark", previewDark);
    document.documentElement.classList.toggle("light", !previewDark);
  }, [preview.enabled, previewDark]);

  const appTheme = useMemo(() => buildAppTheme(effectiveDark), [effectiveDark]);

  return (
    <ConfigProvider locale={zhCN} theme={appTheme}>
      <MotionConfig reducedMotion="user">
        <AntApp className="h-full w-full">
          <ToastApiBinding />
          {preview.enabled ? (
            <V312PreviewWorkbench
              initialScene={preview.scene}
              isDark={previewDark}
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
