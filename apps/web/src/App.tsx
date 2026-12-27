import { AuthGate } from "@/components/shell/AuthGate";
import {
  type DemoScene,
  V314PreviewWorkbench,
  parsePreviewQuery,
} from "@/features/sources/v314-demo";
import { buildAppTheme } from "@/lib/antd-theme";
import { AuthProvider } from "@/lib/auth-context";
import { useTheme } from "@/lib/theme";
import { ToastApiBinding } from "@/lib/toast";
import { App as AntApp, ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import { MotionConfig } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { AppWorkspace } from "./AppWorkspace";

function V314PreviewApp() {
  const initial = useMemo(
    () => parsePreviewQuery(typeof window !== "undefined" ? window.location.search : ""),
    [],
  );
  const [scene, setScene] = useState<DemoScene>(initial.scene);
  const [isDark, setIsDark] = useState<boolean>(initial.isDark);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", isDark);
    root.classList.toggle("light", !isDark);
  }, [isDark]);

  const appTheme = useMemo(() => buildAppTheme(isDark), [isDark]);
  return (
    <ConfigProvider locale={zhCN} theme={appTheme}>
      <MotionConfig reducedMotion="user">
        <AntApp className="h-full w-full">
          <V314PreviewWorkbench
            scene={scene}
            isDark={isDark}
            onChangeScene={setScene}
            onToggleTheme={() => setIsDark((prev) => !prev)}
          />
        </AntApp>
      </MotionConfig>
    </ConfigProvider>
  );
}

function RealApp() {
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
  if (typeof window !== "undefined" && window.location.search.includes("scene=")) {
    return <V314PreviewApp />;
  }
  return <RealApp />;
}
