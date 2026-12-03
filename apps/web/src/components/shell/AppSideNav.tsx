import type { PrimarySection } from "@/lib/router";
import { ApartmentOutlined, BookOutlined, FileTextOutlined } from "@ant-design/icons";
import { Badge, Layout, Menu, theme } from "antd";
import { type FocusEvent, type ReactNode, useEffect, useRef, useState } from "react";

export interface AppSideNavProps {
  activeSection: PrimarySection;
  onSelect: (section: PrimarySection) => void;
  pendingCount?: number;
  driftedCount?: number;
}

const NAV_ITEMS: ReadonlyArray<{
  id: PrimarySection;
  label: string;
  testId: string;
  icon: ReactNode;
}> = [
  { id: "concepts", label: "概念库", testId: "nav-concepts", icon: <BookOutlined /> },
  { id: "graph", label: "图谱", testId: "nav-graph", icon: <ApartmentOutlined /> },
  { id: "documents", label: "文档库", testId: "nav-documents", icon: <FileTextOutlined /> },
];

const LEAVE_COLLAPSE_DELAY_MS = 100;

/**
 * 左侧主导航栏（ADR-036 / ADR-044）：100% 复用 AntD 6 原生 Layout.Sider + Menu + Badge。
 * - 外层固定 56px 占位，Sider 经 inline `position: absolute` 覆盖展开至 160px（避免 AntD
 *   未分层 `.ant-layout-sider { position: relative }` 覆写 Tailwind utility，零挤动）；
 * - 分离 hovered 与 focusWithin 状态：悬停或键盘聚焦均自动展开，离开延迟 100ms 收起，
 *   点击导航项立即收起避免遮挡文档树。
 */
export function AppSideNav({
  activeSection,
  onSelect,
  pendingCount = 0,
  driftedCount = 0,
}: AppSideNavProps) {
  const { token } = theme.useToken();
  const [hovered, setHovered] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const collapsed = !hovered && !focusWithin;

  const clearLeaveTimer = () => {
    if (leaveTimerRef.current !== null) {
      clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  };

  useEffect(
    () => () => {
      if (leaveTimerRef.current !== null) {
        clearTimeout(leaveTimerRef.current);
      }
    },
    [],
  );

  const items = NAV_ITEMS.map((item) => {
    const badgeCount =
      item.id === "concepts" ? pendingCount : item.id === "documents" ? driftedCount : 0;

    return {
      key: item.id,
      icon: (
        <span className="inline-flex items-center">
          <Badge
            dot={collapsed && badgeCount > 0}
            color={token.colorWarning}
            size="small"
            style={{ lineHeight: 1 }}
          >
            {item.icon}
          </Badge>
        </span>
      ),
      label: (
        <span
          className="inline-flex w-full items-center justify-between gap-2"
          data-testid={item.testId}
        >
          <span>{item.label}</span>
          {badgeCount > 0 ? (
            <Badge
              count={badgeCount}
              size="small"
              color={token.colorWarning}
              style={{ fontFamily: "inherit" }}
            />
          ) : null}
        </span>
      ),
    };
  });

  const handleMouseEnter = () => {
    clearLeaveTimer();
    setHovered(true);
  };

  const handleMouseLeave = () => {
    clearLeaveTimer();
    leaveTimerRef.current = setTimeout(() => {
      leaveTimerRef.current = null;
      setHovered(false);
    }, LEAVE_COLLAPSE_DELAY_MS);
  };

  const handleBlur = (event: FocusEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setFocusWithin(false);
    }
  };

  const handleSelect = (section: PrimarySection) => {
    clearLeaveTimer();
    setHovered(false);
    setFocusWithin(false);
    onSelect(section);
  };

  return (
    <div className="relative w-[56px] shrink-0">
      <Layout.Sider
        collapsible
        collapsed={collapsed}
        collapsedWidth={56}
        width={160}
        trigger={null}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onFocus={() => setFocusWithin(true)}
        onBlur={handleBlur}
        data-collapsed={collapsed ? "true" : "false"}
        className="z-30 h-full overflow-hidden"
        style={{
          position: "absolute",
          insetBlock: 0,
          left: 0,
          background: token.colorBgLayout,
          borderRight: `1px solid ${token.colorBorderSecondary}`,
          boxShadow: collapsed ? "none" : token.boxShadowSecondary,
        }}
      >
        <nav aria-label="主导航" data-testid="nav-rail" className="h-full py-2">
          <Menu
            mode="inline"
            selectedKeys={[activeSection]}
            onClick={({ key }) => handleSelect(key as PrimarySection)}
            items={items}
            style={{ background: "transparent", borderInlineEnd: 0 }}
          />
        </nav>
      </Layout.Sider>
    </div>
  );
}
