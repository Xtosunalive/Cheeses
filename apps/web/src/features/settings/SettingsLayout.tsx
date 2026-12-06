import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import type { SettingsPanel } from "@/lib/router";
import { Button, Menu, Tooltip, theme } from "antd";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useState } from "react";
import { AiDiscoveryPanel } from "./AiDiscoveryPanel";
import { LogsPanel } from "./LogsPanel";
import { McpPanel } from "./McpPanel";
import { ModelsPanel } from "./ModelsPanel";
import { PrivacyPanel } from "./PrivacyPanel";
import { ZoneDetailPage } from "./ZoneDetailPage";
import { ZonesPanel } from "./ZonesPanel";

/**
 * 设置二级导航按上游 → 下游物理依赖时序排列（ADR-083，对齐 auto-ontology SettingsNav）：
 * 模型 → 隐私保护 → 语义编译（AI 链）→ 知识域（纯语义主题词典）→ MCP（按域对外开放）→ 运行日志。
 */
const PANEL_META: ReadonlyArray<{
  key: SettingsPanel;
  label: string;
  testId: string;
}> = [
  {
    key: "models",
    label: "模型",
    testId: "settings-menu-models",
  },
  {
    key: "privacy",
    label: "隐私保护",
    testId: "settings-menu-privacy",
  },
  {
    key: "ai-discovery",
    label: "语义编译",
    testId: "settings-menu-ai-discovery",
  },
  {
    key: "zones",
    label: "知识域",
    testId: "settings-menu-zones",
  },
  {
    key: "mcp",
    label: "MCP",
    testId: "settings-menu-mcp",
  },
  {
    key: "logs",
    label: "运行日志",
    testId: "settings-menu-logs",
  },
];

export function settingsPanelTitle(panel: SettingsPanel): string {
  return PANEL_META.find((meta) => meta.key === panel)?.label ?? "设置";
}

export interface SettingsLayoutProps {
  panel: SettingsPanel;
  zoneId?: string;
  onPanelChange: (panel: SettingsPanel) => void;
  onOpenZone: (zoneId: string) => void;
  onBackToZones: () => void;
  onOpenDocument: (documentId: string) => void;
  onZoneNameResolved?: (name: string) => void;
}

/**
 * 「设置」二级布局（ADR-054② / ADR-056）：
 * M10 形态单职责六项：`知识域 / 隐私保护 / 模型 / 语义编译 / MCP / 运行日志`；
 * `语义编译` 已随 M9 挂出；`MCP` 已随 M10 挂出（零未上线空壳占位入口）。
 */
export function SettingsLayout({
  panel,
  zoneId,
  onPanelChange,
  onOpenZone,
  onBackToZones,
  onOpenDocument,
  onZoneNameResolved,
}: SettingsLayoutProps) {
  const { token } = theme.useToken();
  const [collapsed, setCollapsed] = useState(false);
  const activeMeta = PANEL_META.find((meta) => meta.key === panel) ?? {
    key: panel,
    label: "设置",
  };

  const renderPanel = () => {
    switch (panel) {
      case "zones":
        return zoneId ? (
          <ZoneDetailPage
            key={zoneId}
            zoneId={zoneId}
            onBack={onBackToZones}
            onOpenDocument={onOpenDocument}
            onNameResolved={onZoneNameResolved}
          />
        ) : (
          <ZonesPanel onOpenZone={onOpenZone} />
        );
      case "privacy":
        return <PrivacyPanel />;
      case "models":
        return <ModelsPanel />;
      case "ai-discovery":
        return <AiDiscoveryPanel onNavigatePanel={onPanelChange} />;
      case "mcp":
        return <McpPanel />;
      case "logs":
        return <LogsPanel />;
    }
  };

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden">
      <aside
        aria-label="设置导航"
        className="flex h-full shrink-0 flex-col overflow-hidden"
        style={{
          width: collapsed ? 48 : 216,
          // ADR-074 画布反转：设置二级导航属侧栏次级区域，灰底承担
          background: token.colorBgLayout,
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
              icon={collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
              onClick={() => setCollapsed((prev) => !prev)}
              aria-label={collapsed ? "展开设置导航" : "收起设置导航"}
              data-testid="settings-sider-toggle"
            />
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
        style={{ background: token.colorBgContainer }}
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
