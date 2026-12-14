import { AuthGate } from "@/components/shell/AuthGate";
import { buildAppTheme } from "@/lib/antd-theme";
import { AuthProvider } from "@/lib/auth-context";
import { useTheme } from "@/lib/theme";
import { ToastApiBinding } from "@/lib/toast";
import { App as AntApp, ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import { MotionConfig } from "motion/react";
import { useMemo } from "react";
import { AppWorkspace } from "./AppWorkspace";

/**
 * App 组合根。⚠️ 结构约定（QA P0 回归修复）：`<AntApp>` 由本组件自身渲染且 `main.tsx`
 * 不包外层，故消费 AntApp 上下文（`AntApp.useApp()`）的 hook 一律下沉到内层
 * `AppWorkspace`，严禁上移回 `App` 组件体；`useTheme` 为组件内 useState，全树仅此一处。
 */
export function App() {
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
