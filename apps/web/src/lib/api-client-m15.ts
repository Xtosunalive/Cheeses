import {
  API_PATHS,
  type AccountSummary,
  type AuditChainVerifyResponse,
  type AuthSessionResponse,
  type AuthStatusResponse,
  type BackupExportResponse,
  type BackupRestoreCheckResponse,
  type BackupRestoreRunRequest,
  type BackupRestoreRunResponse,
  type BootstrapOwnerRequest,
  type CreateAccountRequest,
  type ListOrgDepartmentsResponse,
  type ListOrgUsersResponse,
  type LoginRequest,
  type OrgSyncRequest,
  type OrgSyncResponse,
  type UpdateAccountRequest,
  apiPathHelpers,
} from "@cheeses/shared";
import { requestJson } from "./api-client-core";

/**
 * v2.0 M15 API 方法分组（认证与会话 / 账号与组织 / 整包备份恢复 / 审计链校验）：
 * 由 api-client.ts 展开并入 apiClient，调用方统一走 `apiClient.<方法名>`。
 */
export const m15ApiClient = {
  getAuthStatus(): Promise<AuthStatusResponse> {
    return requestJson<AuthStatusResponse>(API_PATHS.AUTH_STATUS);
  },

  bootstrapOwner(payload: BootstrapOwnerRequest): Promise<AuthSessionResponse> {
    return requestJson<AuthSessionResponse>(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  login(payload: LoginRequest): Promise<AuthSessionResponse> {
    return requestJson<AuthSessionResponse>(API_PATHS.AUTH_LOGIN, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  logout(): Promise<{ ok: true }> {
    return requestJson<{ ok: true }>(API_PATHS.AUTH_LOGOUT, {
      method: "POST",
    });
  },

  listOrgUsers(): Promise<ListOrgUsersResponse> {
    return requestJson<ListOrgUsersResponse>(API_PATHS.ORG_USERS);
  },

  listOrgDepartments(): Promise<ListOrgDepartmentsResponse> {
    return requestJson<ListOrgDepartmentsResponse>(API_PATHS.ORG_DEPARTMENTS);
  },

  syncOrg(payload: OrgSyncRequest): Promise<OrgSyncResponse> {
    return requestJson<OrgSyncResponse>(API_PATHS.ORG_SYNC, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  createOrgAccount(payload: CreateAccountRequest): Promise<AccountSummary> {
    return requestJson<AccountSummary>(API_PATHS.ORG_ACCOUNTS, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  updateOrgAccount(id: string, payload: UpdateAccountRequest): Promise<AccountSummary> {
    return requestJson<AccountSummary>(apiPathHelpers.orgAccountById(id), {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  exportBackup(): Promise<BackupExportResponse> {
    return requestJson<BackupExportResponse>(API_PATHS.BACKUP_EXPORT, {
      method: "POST",
    });
  },

  checkBackupRestore(file: File): Promise<BackupRestoreCheckResponse> {
    const formData = new FormData();
    formData.append("file", file);
    return requestJson<BackupRestoreCheckResponse>(API_PATHS.BACKUP_RESTORE_CHECK, {
      method: "POST",
      body: formData,
    });
  },

  runBackupRestore(payload: BackupRestoreRunRequest): Promise<BackupRestoreRunResponse> {
    return requestJson<BackupRestoreRunResponse>(API_PATHS.BACKUP_RESTORE_RUN, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  verifyAuditChain(): Promise<AuditChainVerifyResponse> {
    return requestJson<AuditChainVerifyResponse>(API_PATHS.AUDIT_CHAIN_VERIFY);
  },
};
