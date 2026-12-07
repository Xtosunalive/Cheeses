import { useOptionalAuth } from "@/lib/auth-context";
import { toast } from "@/lib/toast";
import { useUnsavedExitGuard } from "@/lib/unsaved-guard";
import { Button, Space, Tag, Tooltip, Typography } from "antd";
import { LogOut, User } from "lucide-react";

const ROLE_LABELS: Record<"owner" | "contributor", string> = {
  owner: "Owner",
  contributor: "Contributor",
};

/**
 * 当前登录用户菜单（独立组件，供顶栏挂载；展示用户名、角色标签与登出按钮）。
 */
export function UserMenu() {
  const auth = useOptionalAuth();
  const { confirmLeaveThrough } = useUnsavedExitGuard();
  if (!auth || !auth.status || !auth.status.authenticated || auth.status.auth_mode !== "required") {
    return null;
  }
  const { status, logout, isLoggingOut } = auth;

  const displayName = status.user?.name || status.account?.username || "owner";
  const role = status.account?.system_role ?? "owner";
  const isSteward = status.steward_domain_ids.length > 0;

  const performLogout = async () => {
    try {
      await logout();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "退出登录失败，请重试。");
    }
  };

  const handleLogout = () => {
    confirmLeaveThrough(() => {
      void performLogout();
    });
  };

  return (
    <Space size={6} data-testid="user-menu">
      <Space size={4} className="items-center">
        <User aria-hidden="true" />
        <Typography.Text data-testid="user-menu-name">{displayName}</Typography.Text>
      </Space>
      <Tag color={role === "owner" ? "blue" : "default"} data-testid="user-menu-role">
        {ROLE_LABELS[role]}
      </Tag>
      {isSteward && role !== "owner" ? (
        <Tag data-testid="user-menu-steward">Steward ({status.steward_domain_ids.length})</Tag>
      ) : null}
      <Tooltip title="退出登录">
        <Button
          type="text"
          size="small"
          icon={<LogOut />}
          loading={isLoggingOut}
          onClick={handleLogout}
          aria-label="退出登录"
          data-testid="btn-logout"
        />
      </Tooltip>
    </Space>
  );
}
