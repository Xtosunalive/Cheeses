import { AuthGate } from "@/components/shell/AuthGate";
import { type V39PreviewScene, V39PreviewWorkbench } from "@/features/sources/v39-demo";
import { buildAppTheme } from "@/lib/antd-theme";
import { AuthProvider } from "@/lib/auth-context";
import { useTheme } from "@/lib/theme";
import { ToastApiBinding } from "@/lib/toast";
import { App as AntApp, ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import { MotionConfig } from "motion/react";
import { useMemo, useState } from "react";
import { AppWorkspace } from "./AppWorkspace";

function resolveV39PreviewParams(): {
  enabled: boolean;
  scene: V39PreviewScene;
  dark: boolean;
} {
  if (typeof window === "undefined") {
    return { enabled: false, scene: "rich-doc", dark: false };
  }
  const params = new URLSearchParams(window.location.search);
  const enabled = params.get("preview") === "v3.9";
  const rawScene = params.get("scene");
  const scene: V39PreviewScene =
    rawScene === "l0-prefill" || rawScene === "cleanup" ? rawScene : "rich-doc";
  const dark = params.get("theme") === "dark";
  return { enabled, scene, dark };
}

/**
 * App 组合根。⚠️ 结构约定（QA P0 回归修复）：`<AntApp>` 由本组件自身渲染且 `main.tsx`
 * 不包外层，故消费 AntApp 上下文（`AntApp.useApp()`）的 hook 一律下沉到内层
 * `AppWorkspace`，严禁上移回 `App` 组件体；`useTheme` 为组件内 useState，全树仅此一处。
 */
export function App() {
  const preview = useMemo(() => resolveV39PreviewParams(), []);
  const [previewDark, setPreviewDark] = useState(preview.dark);
  const { mode: themeMode, resolvedDark, cycleTheme } = useTheme();
  const effectiveDark = preview.enabled ? previewDark : resolvedDark;
  const appTheme = useMemo(() => buildAppTheme(effectiveDark), [effectiveDark]);

  if (preview.enabled) {
    return (
      <ConfigProvider locale={zhCN} theme={appTheme}>
        <MotionConfig reducedMotion="user">
          <AntApp className="h-full w-full">
            <V39PreviewWorkbench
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
