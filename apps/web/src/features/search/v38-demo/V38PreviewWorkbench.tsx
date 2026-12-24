import { Button, Segmented, Space, Tooltip, Typography, theme } from "antd";
import { BookOpen, FileText, Moon, Network, Search, Settings, Sun } from "lucide-react";
import { useState } from "react";
import { V38CleanupScene } from "./V38CleanupScene";
import { V38SearchScene } from "./V38SearchScene";
import { V38SettingsScene } from "./V38SettingsScene";

const { Text } = Typography;

export type PreviewScene = "search" | "cleanup" | "settings-ai" | "settings-mcp";

export function V38PreviewWorkbench({
  initialScene,
  isDark,
  onToggleDark,
}: {
  initialScene: PreviewScene;
  isDark: boolean;
  onToggleDark: () => void;
}) {
  const { token } = theme.useToken();
  const [scene, setScene] = useState<PreviewScene>(initialScene);

  const navItems: Array<{
    key: PreviewScene;
    label: string;
    icon: React.ReactNode;
  }> = [
    { key: "search", label: "搜索", icon: <Search /> },
    { key: "cleanup", label: "数据源与概念库", icon: <FileText /> },
    { key: "settings-ai", label: "模型与队列", icon: <BookOpen /> },
    { key: "settings-mcp", label: "MCP 授权与试查", icon: <Settings /> },
  ];

  return (
    <div
      className="flex h-screen w-screen flex-col overflow-hidden"
      style={{ backgroundColor: token.colorBgLayout }}
    >
      <header
        className="flex h-12 shrink-0 items-center justify-between px-4"
        style={{
          backgroundColor: token.colorBgLayout,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Space size="middle">
          <Text strong>CHEZ v3.8 真实组件预览样稿</Text>
          <Segmented
            size="small"
            value={scene}
            onChange={(v) => setScene(v as PreviewScene)}
            options={[
              { label: "搜索（默认落地）", value: "search" },
              { label: "清旧对照", value: "cleanup" },
              { label: "设置：模型与队列", value: "settings-ai" },
              { label: "设置：MCP 授权与试查", value: "settings-mcp" },
            ]}
          />
        </Space>
        <Tooltip title={isDark ? "切换浅色主题" : "切换深色主题"}>
          <Button
            type="text"
            icon={isDark ? <Sun /> : <Moon />}
            aria-label={isDark ? "切换浅色主题" : "切换深色主题"}
            onClick={onToggleDark}
          />
        </Tooltip>
      </header>

      <div className="flex min-h-0 flex-1">
        <nav
          className="flex w-14 shrink-0 flex-col items-center gap-2 py-3"
          style={{
            backgroundColor: token.colorBgLayout,
            borderRight: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          {navItems.map((item) => (
            <Tooltip key={item.key} title={item.label} placement="right">
              <Button
                type={scene === item.key ? "primary" : "text"}
                icon={item.icon}
                aria-label={item.label}
                onClick={() => setScene(item.key)}
              />
            </Tooltip>
          ))}
          <Tooltip title="图谱（保留只读）" placement="right">
            <Button type="text" icon={<Network />} aria-label="图谱（保留只读）" disabled />
          </Tooltip>
        </nav>

        <main className="flex min-h-0 min-w-0 flex-1">
          {scene === "search" ? (
            <V38SearchScene />
          ) : scene === "cleanup" ? (
            <V38CleanupScene />
          ) : scene === "settings-ai" ? (
            <V38SettingsScene key="ai" initialTab="ai" />
          ) : (
            <V38SettingsScene key="mcp" initialTab="mcp" />
          )}
        </main>
      </div>
    </div>
  );
}
