import type { PrimarySection } from "@/lib/router";
import { theme } from "antd";
import { BookOpen, FileText, Network, Search, Settings } from "lucide-react";
import { type FocusEvent, type ReactNode, useState } from "react";

export interface AppSideNavProps {
  activeSection: PrimarySection;
  onSelect: (section: PrimarySection) => void;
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

/**
 * 左侧主导航栏（ADR-045 / ADR-054②）：1:1 复刻 auto-ontology `NavRail` 结构与动效。
 * - 业务项顺序：文档库 → 概念库 → 图谱（用户裁决 2026-12-05，`ADR-071`）；
 * - 外层固定 48px（w-12）占位，悬停/键盘聚焦时 200ms 平滑浮层展开至 180px（零挤动）；
 * - 图标固定 16px 与恒定左锚点（14px），收起与展开零大小跳变、零位移抖动；
 * - 彻底移除导航角标，全部色板严格取自 AntD 6 `theme.useToken()`；
 * - 底部齿轮「设置」入口（mt-auto 分隔），aria-current 跟随设置路由。
 */
export function AppSideNav({ activeSection, onSelect }: AppSideNavProps) {
  const { token } = theme.useToken();
  const [hovered, setHovered] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);
  const [hoveredItemId, setHoveredItemId] = useState<PrimarySection | null>(null);

  const isExpanded = hovered || focusWithin;

  const handleFocus = (event: FocusEvent<HTMLElement>) => {
    // 仅键盘 Tab 聚焦（:focus-visible）展开，避免鼠标点击导航项后因按钮保留 focus 卡死展开态遮挡文档树
    if (event.target instanceof HTMLElement && event.target.matches(":focus-visible")) {
      setFocusWithin(true);
    }
  };

  const handleBlur = (event: FocusEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setFocusWithin(false);
    }
  };

  const renderItem = (item: {
    id: PrimarySection;
    label: string;
    testId: string;
    icon: ReactNode;
  }) => {
    const isActive = activeSection === item.id;
    const isItemHover = hoveredItemId === item.id;
    return (
      <button
        key={item.id}
        type="button"
        role="menuitem"
        aria-current={isActive ? "page" : undefined}
        aria-label={item.label}
        title={isExpanded ? undefined : item.label}
        data-testid={item.testId}
        onMouseEnter={() => setHoveredItemId(item.id)}
        onMouseLeave={() => setHoveredItemId((prev) => (prev === item.id ? null : prev))}
        onClick={(event) => {
          event.currentTarget.blur();
          // P1-7：点击导航切换路由后立即主动收起悬停展开态，防止遮挡设置页二级导航或文档树
          setHovered(false);
          setFocusWithin(false);
          setHoveredItemId(null);
          onSelect(item.id);
        }}
        className="flex h-9 w-full shrink-0 cursor-pointer items-center gap-3 overflow-hidden rounded-lg border-0 px-2 text-left transition-colors duration-150"
        style={{
          background: isActive
            ? token.colorPrimaryBg
            : isItemHover
              ? token.colorFillTertiary
              : "transparent",
          color: isActive
            ? token.colorPrimary
            : isItemHover
              ? token.colorText
              : token.colorTextSecondary,
        }}
      >
        <span
          aria-hidden="true"
          className="flex h-5 w-5 shrink-0 items-center justify-center lead leading-none"
        >
          {item.icon}
        </span>
        <span
          className={`truncate font-medium whitespace-nowrap transition-opacity duration-150 ${
            isExpanded ? "opacity-100" : "pointer-events-none opacity-0"
          }`}
        >
          {item.label}
        </span>
      </button>
    );
  };

  return (
    <nav
      aria-label="主导航"
      data-testid="nav-rail"
      data-collapsed={isExpanded ? "false" : "true"}
      className="relative h-full w-12 shrink-0 select-none"
      style={{
        background: token.colorBgContainer,
        borderRight: `1px solid ${token.colorBorderSecondary}`,
      }}
    >
      <div
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => {
          setHovered(false);
          setHoveredItemId(null);
        }}
        onFocus={handleFocus}
        onBlur={handleBlur}
        className={`absolute inset-y-0 left-0 flex flex-col overflow-hidden py-3 transition-[width] duration-200 ease-out ${
          isExpanded ? "z-30 w-[180px]" : "w-full"
        }`}
        style={{
          background: token.colorBgContainer,
          borderRight: isExpanded ? `1px solid ${token.colorBorderSecondary}` : "none",
          boxShadow: isExpanded ? token.boxShadowSecondary : "none",
        }}
      >
        <div role="menu" aria-label="业务主视图" className="flex flex-1 flex-col gap-1.5 px-1.5">
          {NAV_ITEMS.map(renderItem)}
        </div>
        <div
          role="menu"
          aria-label="设置入口"
          className="mt-auto flex flex-col gap-1.5 border-0 px-1.5 pt-1.5"
        >
          {renderItem({
            id: "settings",
            label: "设置",
            testId: "nav-settings",
            icon: <Settings />,
          })}
        </div>
      </div>
    </nav>
  );
}
