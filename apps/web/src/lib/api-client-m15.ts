import {
  API_PATHS,
  type AccountSummary,
  type AuditChainVerifyResponse,
  type AuthSessionResponse,
  type AuthStatusResponse,
  BackupExportResponseSchema,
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
import { requestJson, requestWithResponse } from "./api-client-core";

const exportSummary = BackupExportResponseSchema.omit({ created_at: true });

async function readArchive(response: Response) {
  const headers = response.headers;
  const filename = headers
    .get("content-disposition")
    ?.match(/filename="([^"/\\]+\.tar\.gz)"/i)?.[1];
  const archive = await response.blob();
  const summary = exportSummary.safeParse({
    filename,
    archive_sha256: headers.get("x-archive-sha256"),
    file_count: Number(headers.get("x-backup-file-count") ?? Number.NaN),
    empty_dir_count: Number(headers.get("x-backup-empty-dir-count") ?? Number.NaN),
    size_bytes: archive.size,
  });
  if (!summary.success || archive.type !== "application/gzip" || archive.size === 0) {
    throw new Error("备份响应不完整，请重新导出。");
  }
  return { archive, summary: summary.data };
}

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

  async exportBackup() {
    const { archive, summary } = await requestWithResponse(
      API_PATHS.BACKUP_EXPORT,
      { method: "POST" },
      readArchive,
    );
    const link = document.createElement("a");
    link.href = URL.createObjectURL(archive);
    link.download = summary.filename;
    try {
      link.click();
    } finally {
      // 浏览器异步接管下载，下一轮事件循环再释放对象地址。
      setTimeout(() => URL.revokeObjectURL(link.href), 0);
    }
    return summary;
  },

  checkBackupRestore(file: File): Promise<BackupRestoreCheckResponse> {
    const formData = new FormData();
    formData.append("file", file);
    return requestJson<BackupRestoreCheckResponse>(API_PATHS.BACKUP_RESTORE_CHECK, {
      method: "POST",
      body: formData,
    });
  },

  runBackupRestore(
    file: File,
    payload: BackupRestoreRunRequest,
  ): Promise<BackupRestoreRunResponse> {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("archive_sha256", payload.archive_sha256);
    return requestJson<BackupRestoreRunResponse>(API_PATHS.BACKUP_RESTORE_RUN, {
      method: "POST",
      body: formData,
    });
  },

  verifyAuditChain(): Promise<AuditChainVerifyResponse> {
    return requestJson<AuditChainVerifyResponse>(API_PATHS.AUDIT_CHAIN_VERIFY);
  },
};
