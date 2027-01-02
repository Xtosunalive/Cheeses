import { MergedSubNavPortal } from "@/components/shell/MergedSubNavContext";
import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { useOptionalAuth } from "@/lib/auth-context";
import type { SettingsPanel } from "@/lib/router";
import { Button, Menu, Result, Tooltip, theme } from "antd";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { BackupRestorePanel } from "./BackupRestorePanel";
import { LogsPanel } from "./LogsPanel";
import { McpPanel } from "./McpPanel";
import type { McpOpenPassageTarget } from "./McpPreviewQueryCard";
import { ModelsPanel } from "./ModelsPanel";
import { OrgDirectoryPanel } from "./OrgDirectoryPanel";
import { PrivacyPanel } from "./PrivacyPanel";
import type { McpReturnSnapshot } from "./mcp-return-state-pure";

/**
 * 设置二级导航按上游 → 下游物理依赖时序排列（ADR-083 / ADR-090 / v3.10 W2）：
 * 模型与索引 → 隐私保护 → AI 助手（MCP） → 账号与组织（单用户免登录隐藏） → 备份与恢复 → 运行日志。
 */
const PANEL_META: ReadonlyArray<{
  key: SettingsPanel;
  label: string;
  testId: string;
  ownerOnly?: boolean;
}> = [
  {
    key: "models",
    label: "模型与索引",
    testId: "settings-menu-models",
    ownerOnly: true,
  },
  {
    key: "privacy",
    label: "隐私保护",
    testId: "settings-menu-privacy",
    ownerOnly: true,
  },
  {
    key: "mcp",
    label: "AI 助手（MCP）",
    testId: "settings-menu-mcp",
    ownerOnly: true,
  },
  {
    key: "org",
    label: "账号与组织",
    testId: "settings-menu-org",
    ownerOnly: true,
  },
  {
    key: "backup",
    label: "备份与恢复",
    testId: "settings-menu-backup",
    ownerOnly: true,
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
  onPanelChange: (panel: SettingsPanel) => void;
  onBackToGlossary?: () => void;
  onOpenMcpPassageDocument?: (target: McpOpenPassageTarget) => void;
  focusedMcpPassageId?: string | null;
  pendingMcpReturn?: McpReturnSnapshot | null;
  onMcpReturnConsumed?: () => void;
}

/**
 * 「设置」二级布局（ADR-054② / ADR-056 / ADR-090）：
 * 6 个系统级设置面板（全部仅 Owner 可访问）。
 */
function buildSettingsMenuItems(
  visiblePanels: ReadonlyArray<(typeof PANEL_META)[number]>,
  collapsed: boolean,
) {
  return visiblePanels.map((meta) => ({
    key: meta.key,
    label: (
      <span data-testid={meta.testId} className={collapsed ? "sr-only" : undefined}>
        {meta.label}
      </span>
    ),
  }));
}

export function SettingsLayout({
  panel,
  onPanelChange,
  onBackToGlossary,
  onOpenMcpPassageDocument,
  focusedMcpPassageId,
  pendingMcpReturn,
  onMcpReturnConsumed,
}: SettingsLayoutProps) {
  const { token } = theme.useToken();
  const auth = useOptionalAuth();
  const isAuthPending = Boolean(auth?.isLoading && !auth.status);
  const isSingleUserMode = auth?.status?.auth_mode === "disabled_local_only";
  const isOwner = auth === null ? true : auth.status?.account?.system_role === "owner";
  const visiblePanels = PANEL_META.filter(
    (meta) => (!meta.ownerOnly || isOwner) && !(isSingleUserMode && meta.key === "org"),
  );
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    if (isSingleUserMode && panel === "org") {
      onPanelChange("models");
    }
  }, [isSingleUserMode, panel, onPanelChange]);
  const activeMeta = PANEL_META.find((meta) => meta.key === panel) ?? {
    key: panel,
    label: "设置",
    ownerOnly: false,
  };
  const isPanelForbidden = !isAuthPending && !isOwner && Boolean(activeMeta.ownerOnly);

  const renderPanel = () => {
    if (isAuthPending) {
      return null;
    }
    if (isSingleUserMode && panel === "org") {
      return null;
    }
    if (isPanelForbidden) {
      return (
        <Result
          status="403"
          title="仅系统所有者（Owner）可访问"
          subTitle="当前账号为 Contributor，无法查看或修改此项系统设置。"
          extra={
            <Button
              type="primary"
              onClick={() => {
                if (onBackToGlossary) {
                  onBackToGlossary();
                } else if (typeof window !== "undefined") {
                  window.location.hash = "#/glossary";
                }
              }}
            >
              返回概念库
            </Button>
          }
          data-testid="settings-forbidden"
        />
      );
    }
    switch (panel) {
      case "privacy":
        return <PrivacyPanel />;
      case "models":
        return <ModelsPanel />;
      case "mcp":
        return (
          <McpPanel
            onOpenPassageDocument={onOpenMcpPassageDocument}
            focusedPassageId={focusedMcpPassageId}
            pendingReturnSnapshot={pendingMcpReturn}
            onReturnConsumed={onMcpReturnConsumed}
          />
        );
      case "org":
        return <OrgDirectoryPanel />;
      case "backup":
        return <BackupRestorePanel />;
      case "logs":
        return <LogsPanel />;
    }
  };

  const embeddedMenu = (
    <Menu
      mode="inline"
      selectedKeys={[panel]}
      onClick={({ key }) => onPanelChange(key as SettingsPanel)}
      style={{ borderInlineEnd: "none", background: "transparent" }}
      items={buildSettingsMenuItems(visiblePanels, false)}
      data-testid="settings-menu"
    />
  );

  const standaloneSider = (
    <aside
      aria-label="设置导航"
      className="flex h-full shrink-0 flex-col overflow-hidden"
      style={{
        width: collapsed ? 48 : 216,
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
        items={buildSettingsMenuItems(visiblePanels, collapsed)}
        data-testid="settings-menu"
      />
    </aside>
  );

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden">
      <MergedSubNavPortal fallback={standaloneSider}>{embeddedMenu}</MergedSubNavPortal>

      <section
        aria-label="设置内容区"
        className="min-h-0 min-w-0 flex-1 overflow-y-auto px-6 py-4"
        style={{ background: token.colorBgContainer }}
        data-testid="settings-content-scroll"
      >
        <div className="mx-auto max-w-[860px] space-y-4">
          <SemanticPageTitle title={`设置 / ${activeMeta.label}`} />
          {renderPanel()}
        </div>
      </section>
    </div>
  );
}
