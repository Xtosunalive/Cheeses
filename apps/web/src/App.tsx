import { AuthGate } from "@/components/shell/AuthGate";
import { type V313PreviewScene, V313PreviewWorkbench } from "@/features/sources/v313-demo";
import { buildAppTheme, buildMonoPreviewTheme } from "@/lib/antd-theme";
import { AuthProvider } from "@/lib/auth-context";
import { useTheme } from "@/lib/theme";
import { ToastApiBinding } from "@/lib/toast";
import { App as AntApp, ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import { MotionConfig } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { AppWorkspace } from "./AppWorkspace";

const VALID_PREVIEW_SCENES = new Set<V313PreviewScene>([
  "reader",
  "sources",
  "search",
  "glossary",
  "graph",
  "proposals",
]);

function readMonoPreviewConfig(): {
  enabled: boolean;
  initialScene: V313PreviewScene;
  initialDark: boolean;
} {
  if (typeof window === "undefined") {
    return { enabled: false, initialScene: "reader", initialDark: false };
  }
  const params = new URLSearchParams(window.location.search);
  const enabled = params.get("preview") === "v3.13";
  const rawScene = params.get("scene");
  const initialScene: V313PreviewScene =
    rawScene && VALID_PREVIEW_SCENES.has(rawScene as V313PreviewScene)
      ? (rawScene as V313PreviewScene)
      : "reader";
  const initialDark = params.get("theme") === "dark";
  return { enabled, initialScene, initialDark };
}

function MonoPreviewRoot({
  initialScene,
  initialDark,
}: {
  initialScene: V313PreviewScene;
  initialDark: boolean;
}) {
  const [previewDark, setPreviewDark] = useState(initialDark);
  const previewTheme = useMemo(() => buildMonoPreviewTheme(previewDark), [previewDark]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", previewDark);
    document.documentElement.classList.toggle("light", !previewDark);
  }, [previewDark]);

  return (
    <ConfigProvider locale={zhCN} theme={previewTheme}>
      <MotionConfig reducedMotion="user">
        <AntApp className="h-full w-full">
          <ToastApiBinding />
          <V313PreviewWorkbench
            initialScene={initialScene}
            isDark={previewDark}
            onToggleDark={() => setPreviewDark((prev) => !prev)}
          />
        </AntApp>
      </MotionConfig>
    </ConfigProvider>
  );
}

function StandardAppRoot() {
  const { mode: themeMode, resolvedDark, cycleTheme } = useTheme();
  const appTheme = useMemo(() => buildAppTheme(resolvedDark), [resolvedDark]);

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

/**
 * App 组合根。⚠️ 结构约定（QA P0 回归修复）：`<AntApp>` 由本组件自身渲染且 `main.tsx`
 * 不包外层，故消费 AntApp 上下文（`AntApp.useApp()`）的 hook 一律下沉到内层
 * `AppWorkspace`，严禁上移回 `App` 组件体；`useTheme` 为组件内 useState，全树仅此一处。
 */
export function App() {
  const previewConfig = useMemo(() => readMonoPreviewConfig(), []);
  if (previewConfig.enabled) {
    return (
      <MonoPreviewRoot
        initialScene={previewConfig.initialScene}
        initialDark={previewConfig.initialDark}
      />
    );
  }
  return <StandardAppRoot />;
}
