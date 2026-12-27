import { useOptionalAuth } from "@/lib/auth-context";
import { toast } from "@/lib/toast";
import { useUnsavedExitGuard } from "@/lib/unsaved-guard";
import { Button, Space, Tag, Tooltip, Typography } from "antd";
import { LogOut, User } from "lucide-react";

const ROLE_LABELS: Record<"owner" | "contributor", string> = {
  owner: "Owner",
  contributor: "Contributor",
};

export interface UserMenuProps {
  compact?: boolean;
}

/**
 * 当前登录用户菜单（供合并侧栏底部或独立顶栏挂载；展示用户名、角色标签与登出按钮）。
 */
export function UserMenu({ compact = false }: UserMenuProps) {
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

  if (compact) {
    return (
      <div className="flex flex-col items-center gap-1" data-testid="user-menu">
        <Tooltip title={`${displayName}（${ROLE_LABELS[role]}）`} placement="right">
          <span className="flex h-7 w-7 items-center justify-center" aria-label={displayName}>
            <User aria-hidden="true" />
          </span>
        </Tooltip>
        <Tooltip title="退出登录" placement="right">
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
      </div>
    );
  }

  return (
    <Space size={6} className="min-w-0 flex-wrap" data-testid="user-menu">
      <Space size={4} className="min-w-0 items-center">
        <User aria-hidden="true" />
        <Typography.Text ellipsis className="max-w-24" data-testid="user-menu-name">
          {displayName}
        </Typography.Text>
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
