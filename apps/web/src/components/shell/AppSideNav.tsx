import type { PrimarySection } from "@/lib/router";
import { ApartmentOutlined, BookOutlined, FileTextOutlined } from "@ant-design/icons";
import { Badge, Layout, Menu, theme } from "antd";
import type { ReactNode } from "react";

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

export function AppSideNav({
  activeSection,
  onSelect,
  pendingCount = 0,
  driftedCount = 0,
}: AppSideNavProps) {
  const { token } = theme.useToken();

  const items = NAV_ITEMS.map((item) => {
    const badgeCount =
      item.id === "concepts" ? pendingCount : item.id === "documents" ? driftedCount : 0;

    return {
      key: item.id,
      icon: item.icon,
      label: (
        <span className="inline-flex items-center gap-1.5" data-testid={item.testId}>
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

  return (
    <Layout.Sider
      width={148}
      className="shrink-0"
      style={{
        background: token.colorBgLayout,
        borderRight: `1px solid ${token.colorBorderSecondary}`,
      }}
    >
      <nav aria-label="主导航" data-testid="nav-rail" className="h-full px-1.5 py-2">
        <Menu
          mode="inline"
          inlineCollapsed={false}
          selectedKeys={[activeSection]}
          onClick={({ key }) => onSelect(key as PrimarySection)}
          items={items}
          style={{ background: "transparent", borderInlineEnd: 0 }}
        />
      </nav>
    </Layout.Sider>
  );
}
