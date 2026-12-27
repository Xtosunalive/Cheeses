import {
  type DemoScene,
  V314PreviewWorkbench,
  parsePreviewQuery,
} from "@/features/sources/v314-demo";
import { buildAppTheme } from "@/lib/antd-theme";
import { useTheme } from "@/lib/theme";
import { App as AntApp, ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import { MotionConfig } from "motion/react";
import { useEffect, useMemo, useState } from "react";

export function App() {
  const { resolvedDark } = useTheme();
  const initial = useMemo(
    () => parsePreviewQuery(typeof window !== "undefined" ? window.location.search : ""),
    [],
  );
  const [scene, setScene] = useState<DemoScene>(initial.scene);
  const [isDark, setIsDark] = useState<boolean>(
    typeof window !== "undefined" && window.location.search.includes("theme=")
      ? initial.isDark
      : resolvedDark,
  );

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
