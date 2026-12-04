import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import type { SettingsPanel } from "@/lib/router";
import { Button, Menu, Tooltip, theme } from "antd";
import { useState } from "react";
import { ModelsMcpPanel } from "./ModelsMcpPanel";
import { PiiPanel } from "./PiiPanel";
import { ZonesPanel } from "./ZonesPanel";

const PANEL_META: ReadonlyArray<{
  key: SettingsPanel;
  label: string;
  testId: string;
}> = [
  {
    key: "zones",
    label: "知识域",
    testId: "settings-menu-zones",
  },
  {
    key: "pii",
    label: "敏感信息保护（PII）",
    testId: "settings-menu-pii",
  },
  {
    key: "models",
    label: "模型、MCP 与日志",
    testId: "settings-menu-models",
  },
];

export function settingsPanelTitle(panel: SettingsPanel): string {
  return PANEL_META.find((meta) => meta.key === panel)?.label ?? "设置";
}

export interface SettingsLayoutProps {
  panel: SettingsPanel;
  onPanelChange: (panel: SettingsPanel) => void;
}

/**
 * 「设置」二级布局（ADR-054② / 契约 07 §1.2）：可折叠二级侧栏 + 唯一语义 `<h1>`。
 * M8 形态仅 3 个子页；第 4 项「AI 发现与编译」按 ADR-055 随 M9 的 `AiDiscoveryPanel`
 * 一起上线，本期严禁渲染悬空入口。卡片 2「本机 MCP 接入」同理归 M10。
 */
export function SettingsLayout({ panel, onPanelChange }: SettingsLayoutProps) {
  const { token } = theme.useToken();
  const [collapsed, setCollapsed] = useState(false);
  const activeMeta = PANEL_META.find((meta) => meta.key === panel) ?? {
    key: panel,
    label: "设置",
  };

  const renderPanel = () => {
    switch (panel) {
      case "zones":
        return <ZonesPanel />;
      case "pii":
        return <PiiPanel />;
      case "models":
        return <ModelsMcpPanel />;
    }
  };

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden">
      <aside
        aria-label="设置导航"
        className="flex h-full shrink-0 flex-col overflow-hidden"
        style={{
          width: collapsed ? 48 : 216,
          background: token.colorBgContainer,
          borderRight: `1px solid ${token.colorBorderSecondary}`,
          transition: "width 200ms ease-out",
        }}
        data-testid="settings-sider"
        data-collapsed={collapsed ? "true" : "false"}
      >
        <div className="flex items-center gap-1.5 px-2 pt-2 pb-1">
          <Tooltip title={collapsed ? "展开设置导航" : "收起设置导航"} placement="right">
            <Button
              type="text"
              size="small"
              onClick={() => setCollapsed((prev) => !prev)}
              aria-label={collapsed ? "展开设置导航" : "收起设置导航"}
              data-testid="settings-sider-toggle"
            >
              {collapsed ? "»" : "«"}
            </Button>
          </Tooltip>
        </div>

        <Menu
          mode="inline"
          inlineCollapsed={collapsed}
          selectedKeys={[panel]}
          onClick={({ key }) => onPanelChange(key as SettingsPanel)}
          style={{ borderInlineEnd: "none" }}
          items={PANEL_META.map((meta) => ({
            key: meta.key,
            label: (
              <span data-testid={meta.testId} className={collapsed ? "sr-only" : undefined}>
                {meta.label}
              </span>
            ),
          }))}
          data-testid="settings-menu"
        />
      </aside>

      <section
        aria-label="设置内容区"
        className="min-h-0 min-w-0 flex-1 overflow-y-auto px-6 py-4"
        style={{ background: token.colorBgLayout }}
      >
        <div className="mx-auto max-w-[860px] space-y-4">
          {/* 可见路径唯一由顶栏面包屑承担（契约 07 §三.3）：此处仅保留读屏语义 h1 */}
          <SemanticPageTitle title={`设置 / ${activeMeta.label}`} />
          {renderPanel()}
        </div>
      </section>
    </div>
  );
}
