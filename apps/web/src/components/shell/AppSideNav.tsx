import { UserMenu } from "@/components/shell/UserMenu";
import type { PrimarySection } from "@/lib/router";
import { Tooltip, theme } from "antd";
import { BookOpen, FileText, Inbox, Network, Search, Settings } from "lucide-react";
import { type ReactNode, useState } from "react";

export interface AppSideNavProps {
  activeSection: PrimarySection;
  onSelect: (section: PrimarySection) => void;
  collapsed?: boolean;
  resolvedDark?: boolean;
  onBrandClick?: () => void;
  governancePendingCount?: number;
  onOpenGovernance?: () => void;
  onSubNavHostChange?: (el: HTMLDivElement | null) => void;
}

const NAV_ITEMS: ReadonlyArray<{
  id: PrimarySection;
  label: string;
  testId: string;
  icon: ReactNode;
}> = [
  { id: "search", label: "搜索", testId: "nav-search", icon: <Search /> },
  { id: "sources", label: "数据源", testId: "nav-sources", icon: <FileText /> },
  { id: "glossary", label: "概念库", testId: "nav-glossary", icon: <BookOpen /> },
  { id: "graph", label: "图谱", testId: "nav-graph", icon: <Network /> },
];

function SideNavRow(props: {
  label: string;
  testId: string;
  icon: ReactNode;
  isActive: boolean;
  isHovered: boolean;
  collapsed: boolean;
  trailing?: ReactNode;
  collapsedDot?: boolean;
  onHoverChange: (hovered: boolean) => void;
  onClick: () => void;
}) {
  const { token } = theme.useToken();
  const { label, testId, icon, isActive, isHovered, collapsed, trailing, collapsedDot } = props;
  const button = (
    <button
      type="button"
      role="menuitem"
      aria-current={isActive ? "page" : undefined}
      aria-label={label}
      data-testid={testId}
      onMouseEnter={() => props.onHoverChange(true)}
      onMouseLeave={() => props.onHoverChange(false)}
      onClick={props.onClick}
      className={`flex h-9 w-full shrink-0 cursor-pointer items-center overflow-hidden rounded-lg border-0 text-left transition-colors duration-150 ${
        collapsed ? "justify-center px-0" : "justify-between gap-2 px-2.5"
      }`}
      style={{
        background: isActive
          ? token.colorPrimary
          : isHovered
            ? token.colorFillTertiary
            : "transparent",
        color: isActive
          ? token.colorBgContainer
          : isHovered
            ? token.colorText
            : token.colorTextSecondary,
      }}
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <span
          aria-hidden="true"
          className="relative flex h-5 w-5 shrink-0 items-center justify-center lead leading-none"
        >
          {icon}
          {collapsed && collapsedDot ? (
            <span
              className="absolute top-0 right-0 size-1.5 rounded-full"
              style={{ background: token.colorWarning }}
            />
          ) : null}
        </span>
        {!collapsed ? (
          <span
            className={
              isActive ? "truncate font-medium whitespace-nowrap" : "truncate whitespace-nowrap"
            }
          >
            {label}
          </span>
        ) : null}
      </span>
      {!collapsed ? trailing : null}
    </button>
  );
  return collapsed ? (
    <Tooltip title={label} placement="right">
      {button}
    </Tooltip>
  ) : (
    button
  );
}

/**
 * Cheeses Mono C 版合并侧栏（v3.13 W2）：
 * 展开宽 232px、收起宽 60px，底色 `token.colorBgLayout`，右侧 1px 发丝线；
 * 顶部品牌区 + 主导航（含可选待办计数胶囊）+ 中部二级宿主 + 底部设置与账号。
 */
export function AppSideNav({
  activeSection,
  onSelect,
  collapsed = false,
  resolvedDark = false,
  onBrandClick,
  governancePendingCount = 0,
  onOpenGovernance,
  onSubNavHostChange,
}: AppSideNavProps) {
  const { token } = theme.useToken();
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const govActive = activeSection === "governance";

  const governancePill = (
    <span
      className="micro inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 font-medium tabular-nums"
      style={{
        background: govActive ? token.colorBgContainer : token.colorFillQuaternary,
        color: govActive ? token.colorPrimary : token.colorTextSecondary,
      }}
    >
      <span
        aria-hidden="true"
        className="size-1.5 rounded-full"
        style={{
          background: governancePendingCount > 0 ? token.colorText : token.colorTextQuaternary,
        }}
      />
      <span>{governancePendingCount}</span>
    </span>
  );

  return (
    <nav
      aria-label="主导航"
      data-testid="nav-rail"
      data-collapsed={collapsed ? "true" : "false"}
      className={`flex h-full shrink-0 flex-col overflow-hidden transition-[width] duration-200 ease-out select-none ${
        collapsed ? "w-[60px]" : "w-[232px]"
      }`}
      style={{
        background: token.colorBgLayout,
        borderRight: `1px solid ${token.colorBorderSecondary}`,
      }}
    >
      <div
        className={`flex h-12 shrink-0 items-center ${collapsed ? "justify-center px-2" : "px-3"}`}
      >
        <button
          type="button"
          onClick={onBrandClick ?? (() => onSelect("glossary"))}
          aria-label="Cheeses 首页"
          data-testid="brand-home"
          className="flex min-w-0 cursor-pointer items-center gap-2 rounded-[6px] border-0 bg-transparent px-1 py-1 transition-opacity duration-150 hover:opacity-80"
          style={{ color: token.colorText }}
        >
          <img
            src={resolvedDark ? "/brand-logo.png" : "/brand-logo-dark.png"}
            alt="Cheeses"
            className="size-6 shrink-0 object-contain"
            draggable={false}
          />
          {!collapsed ? <span className="truncate font-semibold">Cheeses</span> : null}
        </button>
      </div>

      <div role="menu" aria-label="业务主视图" className="flex shrink-0 flex-col gap-1 px-2 py-2.5">
        {NAV_ITEMS.map((item) => (
          <SideNavRow
            key={item.id}
            label={item.label}
            testId={item.testId}
            icon={item.icon}
            isActive={activeSection === item.id}
            isHovered={hoveredKey === item.id}
            collapsed={collapsed}
            onHoverChange={(h) => setHoveredKey(h ? item.id : null)}
            onClick={() => onSelect(item.id)}
          />
        ))}
        {onOpenGovernance ? (
          <SideNavRow
            label="待办"
            testId="top-governance-badge"
            icon={<Inbox />}
            isActive={govActive}
            isHovered={hoveredKey === "governance"}
            collapsed={collapsed}
            trailing={governancePill}
            collapsedDot={governancePendingCount > 0}
            onHoverChange={(h) => setHoveredKey(h ? "governance" : null)}
            onClick={onOpenGovernance}
          />
        ) : null}
      </div>

      <div
        aria-hidden="true"
        className="mx-2 h-px shrink-0"
        style={{ background: token.colorBorderSecondary, display: collapsed ? "none" : undefined }}
      />
      <div
        ref={onSubNavHostChange}
        className="min-h-0 flex-1 overflow-y-auto px-2 py-2"
        style={{ display: collapsed ? "none" : undefined }}
        hidden={collapsed}
        data-testid="merged-subnav-host"
      />
      {collapsed ? <div className="flex-1" aria-hidden="true" /> : null}

      <div
        role="menu"
        aria-label="设置入口"
        className={`mt-auto flex shrink-0 flex-col gap-2 px-2 py-2.5 ${collapsed ? "items-center" : ""}`}
        style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
      >
        <SideNavRow
          label="设置"
          testId="nav-settings"
          icon={<Settings />}
          isActive={activeSection === "settings"}
          isHovered={hoveredKey === "settings"}
          collapsed={collapsed}
          onHoverChange={(h) => setHoveredKey(h ? "settings" : null)}
          onClick={() => onSelect("settings")}
        />
        <div className={collapsed ? "flex justify-center" : "px-1.5"}>
          <UserMenu compact={collapsed} />
        </div>
      </div>
    </nav>
  );
}
