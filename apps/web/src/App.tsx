import { AuthGate } from "@/components/shell/AuthGate";
import { type V310PreviewScene, V310PreviewWorkbench } from "@/features/settings/v310-demo";
import { buildAppTheme } from "@/lib/antd-theme";
import { AuthProvider } from "@/lib/auth-context";
import { useTheme } from "@/lib/theme";
import { ToastApiBinding } from "@/lib/toast";
import { App as AntApp, ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import { MotionConfig } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { AppWorkspace } from "./AppWorkspace";

function resolveV310PreviewParams(): {
  enabled: boolean;
  scene: V310PreviewScene;
  dark: boolean;
} {
  if (typeof window === "undefined") {
    return { enabled: false, scene: "settings-models", dark: false };
  }
  const params = new URLSearchParams(window.location.search);
  const enabled = params.get("preview") === "v3.10";
  const rawScene = params.get("scene");
  const scene: V310PreviewScene =
    rawScene === "ondemand-prefill" || rawScene === "search-summary" ? rawScene : "settings-models";
  const dark = params.get("theme") === "dark";
  return { enabled, scene, dark };
}

/**
 * App 组合根。⚠️ 结构约定（QA P0 回归修复）：`<AntApp>` 由本组件自身渲染且 `main.tsx`
 * 不包外层，故消费 AntApp 上下文（`AntApp.useApp()`）的 hook 一律下沉到内层
 * `AppWorkspace`，严禁上移回 `App` 组件体；`useTheme` 为组件内 useState，全树仅此一处。
 */
export function App() {
  const preview = useMemo(() => resolveV310PreviewParams(), []);
  const [previewDark, setPreviewDark] = useState(preview.dark);
  const { mode: themeMode, resolvedDark, cycleTheme } = useTheme();
  const effectiveDark = preview.enabled ? previewDark : resolvedDark;
  const appTheme = useMemo(() => buildAppTheme(effectiveDark), [effectiveDark]);

  useEffect(() => {
    if (!preview.enabled || typeof document === "undefined") return;
    document.documentElement.classList.toggle("dark", previewDark);
  }, [preview.enabled, previewDark]);

  if (preview.enabled) {
    return (
      <ConfigProvider locale={zhCN} theme={appTheme}>
        <MotionConfig reducedMotion="user">
          <AntApp className="h-full w-full">
            <V310PreviewWorkbench
              initialScene={preview.scene}
              isDark={previewDark}
              onToggleDark={() => setPreviewDark((prev) => !prev)}
            />
          </AntApp>
        </MotionConfig>
      </ConfigProvider>
    );
  }

  return (
    <ConfigProvider locale={zhCN} theme={appTheme}>
      <MotionConfig reducedMotion="user">
        <AntApp className="h-full w-full">
          <ToastApiBinding />
          <AuthProvider>
            <AuthGate>
              <AppWorkspace
                themeMode={themeMode}
                resolvedDark={resolvedDark}
                onToggleTheme={cycleTheme}
              />
            </AuthGate>
          </AuthProvider>
        </AntApp>
      </MotionConfig>
    </ConfigProvider>
  );
}
