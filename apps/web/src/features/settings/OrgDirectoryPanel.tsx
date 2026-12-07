import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type {
  AccountSummary,
  OrgSyncFormat,
  OrgSyncResponse,
  OrgUser,
  SharedSystemRole,
} from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Input,
  List,
  Segmented,
  Select,
  Space,
  Spin,
  Switch,
  Tag,
  Typography,
  theme,
} from "antd";
import { KeyRound, Link2, Upload, UserPlus } from "lucide-react";
import { type ChangeEvent, useMemo, useRef, useState } from "react";
import { BindOidcModal, CreateAccountModal, ResetPasswordModal } from "./OrgAccountModals";

/**
 * 设置 → 账号与组织（v2.0 M15，AC-R15-01 / AC-R15-02）：
 * - 卡片 1：组织目录导入（CSV / JSON / SCIM 批量同步，自动派生只读 PII 词源）；
 * - 卡片 2：组织成员与账号（创建账号、改角色、启停、重置密码、绑定 OIDC Subject / 邮箱）。
 */
export function OrgDirectoryPanel() {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [syncFormat, setSyncFormat] = useState<OrgSyncFormat>("csv");
  const [syncPayload, setSyncPayload] = useState("");
  const [lastSyncResult, setLastSyncResult] = useState<OrgSyncResponse | null>(null);
  const [createTargetUser, setCreateTargetUser] = useState<OrgUser | null>(null);
  const [resetTargetAccount, setResetTargetAccount] = useState<AccountSummary | null>(null);
  const [bindTargetAccount, setBindTargetAccount] = useState<AccountSummary | null>(null);

  const orgUsersQuery = useQuery({
    queryKey: queryKeys.orgUsers,
    queryFn: apiClient.listOrgUsers,
    staleTime: 15_000,
  });

  const syncMutation = useMutation({
    mutationFn: () => {
      const trimmed = syncPayload.trim();
      let payload: string | Record<string, unknown> | unknown[] = trimmed;
      if (syncFormat !== "csv") {
        payload = JSON.parse(trimmed) as Record<string, unknown> | unknown[];
      }
      return apiClient.syncOrg({ format: syncFormat, payload });
    },
    onSuccess: async (res) => {
      setLastSyncResult(res);
      toast.success(
        `同步完成：部门 ${res.synced_departments}、人员 ${res.synced_users}、派生 PII ${res.pii_derived_count} 条`,
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.orgUsers });
      await queryClient.invalidateQueries({ queryKey: queryKeys.orgDepartments });
      await queryClient.invalidateQueries({ queryKey: queryKeys.securitySettings });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "组织同步失败，请检查格式后重试。");
    },
  });

  const updateAccountMutation = useMutation({
    mutationFn: ({
      accountId,
      patch,
    }: {
      accountId: string;
      patch: Parameters<typeof apiClient.updateOrgAccount>[1];
    }) => apiClient.updateOrgAccount(accountId, patch),
    onSuccess: async () => {
      toast.success("已更新账号状态");
      await queryClient.invalidateQueries({ queryKey: queryKeys.orgUsers });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "更新账号失败，请重试。");
    },
  });

  const accountByUserId = useMemo(() => {
    const map = new Map<string, AccountSummary>();
    for (const acc of orgUsersQuery.data?.accounts ?? []) {
      map.set(acc.user_id, acc);
    }
    return map;
  }, [orgUsersQuery.data?.accounts]);

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setSyncPayload(text);
    if (file.name.toLowerCase().endsWith(".json")) {
      setSyncFormat("json");
    } else if (file.name.toLowerCase().endsWith(".csv")) {
      setSyncFormat("csv");
    }
    event.target.value = "";
  };

  const handleSyncSubmit = () => {
    if (!syncPayload.trim()) {
      toast.warning("请先输入或选择组织目录内容");
      return;
    }
    if (syncFormat !== "csv") {
      try {
        JSON.parse(syncPayload.trim());
      } catch {
        toast.error("JSON 格式无效，请检查后重试。");
        return;
      }
    }
    syncMutation.mutate();
  };

  const users = orgUsersQuery.data?.users ?? [];

  return (
    <div className="flex flex-col gap-4" data-testid="settings-org-panel">
      <Card
        size="small"
        title="组织目录导入"
        extra={
          <Space size={8}>
            <Segmented<OrgSyncFormat>
              size="small"
              value={syncFormat}
              onChange={(val) => setSyncFormat(val)}
              options={[
                { label: "CSV", value: "csv" },
                { label: "JSON", value: "json" },
                { label: "SCIM", value: "scim" },
              ]}
              data-testid="org-sync-format"
            />
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.json,text/csv,application/json"
              className="hidden"
              onChange={(e) => void handleFileChange(e)}
              data-testid="org-sync-file-input"
            />
            <Button
              size="small"
              icon={<Upload />}
              onClick={() => fileInputRef.current?.click()}
              data-testid="btn-org-select-file"
            >
              选择文件
            </Button>
          </Space>
        }
        data-testid="org-sync-card"
      >
        <div className="space-y-3">
          <Input.TextArea
            rows={5}
            value={syncPayload}
            onChange={(e) => setSyncPayload(e.target.value)}
            placeholder={
              syncFormat === "csv"
                ? "粘贴组织 CSV（含姓名、花名、部门、职位、手机、邮箱等列）"
                : "粘贴 JSON 或 SCIM 批量推送载荷"
            }
            data-testid="org-sync-textarea"
          />
          <div className="flex items-center justify-between gap-2">
            <Typography.Text type="secondary">
              导入按 external_ref 幂等更新，并自动派生只读组织隐私词源。
            </Typography.Text>
            <Button
              type="primary"
              size="small"
              loading={syncMutation.isPending}
              onClick={handleSyncSubmit}
              data-testid="btn-org-sync-submit"
            >
              导入并同步
            </Button>
          </div>
          {lastSyncResult ? (
            <Alert
              type="success"
              showIcon
              message={`同步部门 ${lastSyncResult.synced_departments} 个、人员 ${lastSyncResult.synced_users} 名、停用 ${lastSyncResult.disabled_users} 名、派生 PII 词条 ${lastSyncResult.pii_derived_count} 条`}
              data-testid="org-sync-result"
            />
          ) : null}
        </div>
      </Card>

      <Card size="small" title="组织成员与账号" data-testid="org-members-card">
        {orgUsersQuery.isLoading ? (
          <div className="flex justify-center py-8">
            <Spin />
          </div>
        ) : orgUsersQuery.isError ? (
          <QueryErrorState
            error={orgUsersQuery.error}
            onRetry={() => void orgUsersQuery.refetch()}
            compact
          />
        ) : users.length === 0 ? (
          <div
            className="rounded-[6px] px-3 py-6 text-center"
            style={{ background: token.colorFillQuaternary, color: token.colorTextTertiary }}
            data-testid="org-members-empty"
          >
            暂无组织成员，请先导入组织目录
          </div>
        ) : (
          <List
            size="small"
            split
            dataSource={users}
            rowKey={(item) => item.user_id}
            data-testid="org-members-list"
            renderItem={(user) => {
              const account = accountByUserId.get(user.user_id);
              return (
                <List.Item
                  data-testid={`org-member-row-${user.user_id}`}
                  actions={
                    account
                      ? [
                          <Select<SharedSystemRole>
                            key="role"
                            size="small"
                            value={account.system_role}
                            disabled={updateAccountMutation.isPending}
                            onChange={(role) =>
                              updateAccountMutation.mutate({
                                accountId: account.account_id,
                                patch: { system_role: role },
                              })
                            }
                            options={[
                              { label: "Owner", value: "owner" },
                              { label: "Contributor", value: "contributor" },
                            ]}
                            aria-label={`调整 ${user.name} 的角色`}
                            data-testid={`account-role-select-${account.account_id}`}
                          />,
                          <Switch
                            key="status"
                            size="small"
                            checked={account.status === "active"}
                            disabled={updateAccountMutation.isPending}
                            onChange={(checked) =>
                              updateAccountMutation.mutate({
                                accountId: account.account_id,
                                patch: { status: checked ? "active" : "disabled" },
                              })
                            }
                            aria-label={`启用或停用 ${account.username}`}
                            data-testid={`account-status-switch-${account.account_id}`}
                          />,
                          <Button
                            key="password"
                            size="small"
                            type="text"
                            icon={<KeyRound />}
                            onClick={() => setResetTargetAccount(account)}
                            aria-label={`重置 ${account.username} 密码`}
                            data-testid={`btn-reset-password-${account.account_id}`}
                          />,
                          <Button
                            key="oidc"
                            size="small"
                            type="text"
                            icon={<Link2 />}
                            onClick={() => setBindTargetAccount(account)}
                            aria-label={`绑定 ${account.username} OIDC`}
                            data-testid={`btn-bind-oidc-${account.account_id}`}
                          />,
                        ]
                      : [
                          <Button
                            key="create"
                            size="small"
                            icon={<UserPlus />}
                            disabled={user.status !== "active"}
                            onClick={() => setCreateTargetUser(user)}
                            data-testid={`btn-create-account-${user.user_id}`}
                          >
                            创建账号
                          </Button>,
                        ]
                  }
                >
                  <List.Item.Meta
                    title={
                      <Space size={6} wrap>
                        <Typography.Text strong>{user.name}</Typography.Text>
                        {user.aliases.length > 0 ? (
                          <Typography.Text type="secondary">
                            （{user.aliases.join("、")}）
                          </Typography.Text>
                        ) : null}
                        <Tag color={user.status === "active" ? "green" : "default"}>
                          {user.status === "active" ? "在职" : "已停用"}
                        </Tag>
                        {account ? (
                          <Tag data-testid={`account-username-tag-${account.account_id}`}>
                            @{account.username}
                          </Tag>
                        ) : null}
                        {account?.oidc_subject ? (
                          <Tag color="blue">OIDC: {account.oidc_subject}</Tag>
                        ) : null}
                      </Space>
                    }
                    description={
                      <Space size={8} wrap>
                        {user.department_name ? <span>{user.department_name}</span> : null}
                        {user.role_title ? <span>{user.role_title}</span> : null}
                        {user.email ? <span>{user.email}</span> : null}
                      </Space>
                    }
                  />
                </List.Item>
              );
            }}
          />
        )}
      </Card>

      <CreateAccountModal user={createTargetUser} onClose={() => setCreateTargetUser(null)} />
      <ResetPasswordModal
        account={resetTargetAccount}
        onClose={() => setResetTargetAccount(null)}
      />
      <BindOidcModal account={bindTargetAccount} onClose={() => setBindTargetAccount(null)} />
    </div>
  );
}
