// @vitest-environment happy-dom
import { AuditChainCard } from "@/features/settings/AuditChainCard";
import { BackupRestorePanel } from "@/features/settings/BackupRestorePanel";
import { OrgDirectoryPanel } from "@/features/settings/OrgDirectoryPanel";
import { OrgPiiReadonlyCard } from "@/features/settings/OrgPiiReadonlyCard";
import { SettingsLayout } from "@/features/settings/SettingsLayout";
import { apiClient } from "@/lib/api-client";
import { AuthProvider } from "@/lib/auth-context";
import { ToastApiBinding } from "@/lib/toast";
import type { PiiConfig } from "@cheeses/shared";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App as AntApp } from "antd";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createInteractiveQueryClient,
  flushModalMotion,
  setupDomShims,
} from "./helpers/ui-test-utils";

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return {
    ...actual,
    apiClient: {
      ...actual.apiClient,
      listOrgUsers: vi.fn(),
      syncOrg: vi.fn(),
      createOrgAccount: vi.fn(),
      updateOrgAccount: vi.fn(),
      exportBackup: vi.fn(),
      checkBackupRestore: vi.fn(),
      runBackupRestore: vi.fn(),
      verifyAuditChain: vi.fn(),
      getAuthStatus: vi.fn(),
    },
  };
});

function Harness({ children }: { children: ReactNode }) {
  return (
    <AntApp>
      <ToastApiBinding />
      <QueryClientProvider client={createInteractiveQueryClient()}>{children}</QueryClientProvider>
    </AntApp>
  );
}

describe("SPEC M15 settings panels (AC-R15-01~03 / AC-R20-01 / 剧本 17-18)", () => {
  beforeEach(() => {
    setupDomShims();
    vi.mocked(apiClient.listOrgUsers).mockReset();
    vi.mocked(apiClient.syncOrg).mockReset();
    vi.mocked(apiClient.createOrgAccount).mockReset();
    vi.mocked(apiClient.updateOrgAccount).mockReset();
    vi.mocked(apiClient.exportBackup).mockReset();
    vi.mocked(apiClient.checkBackupRestore).mockReset();
    vi.mocked(apiClient.runBackupRestore).mockReset();
    vi.mocked(apiClient.verifyAuditChain).mockReset();
  });

  afterEach(() => {
    cleanup();
    flushModalMotion();
  });

  it("includes 账号与组织 and 备份与恢复 in SettingsLayout navigation", () => {
    vi.mocked(apiClient.listOrgUsers).mockResolvedValue({ users: [], accounts: [] });
    render(
      <Harness>
        <SettingsLayout
          panel="org"
          onPanelChange={() => undefined}
          onOpenZone={() => undefined}
          onBackToZones={() => undefined}
          onOpenDocument={() => undefined}
        />
      </Harness>,
    );

    expect(screen.getByTestId("settings-menu-org").textContent).toBe("账号与组织");
    expect(screen.getByTestId("settings-menu-backup").textContent).toBe("备份与恢复");
    expect(screen.getByTestId("settings-org-panel")).not.toBeNull();
  });

  it("syncs org CSV and manages member accounts in OrgDirectoryPanel", async () => {
    vi.mocked(apiClient.listOrgUsers).mockResolvedValue({
      users: [
        {
          user_id: "u-1",
          external_ref: "ext-1",
          employee_code: "E001",
          name: "李明",
          aliases: ["大明"],
          department_id: "d-1",
          department_name: "研发部",
          role_title: "架构师",
          email: "liming@example.com",
          phone: "13800001111",
          status: "active",
          source: "csv",
          updated_at: "2026-12-07T00:00:00Z",
        },
      ],
      accounts: [
        {
          account_id: "acc-1",
          user_id: "u-1",
          username: "liming",
          system_role: "contributor",
          oidc_subject: null,
          status: "active",
          created_at: "2026-12-07T00:00:00Z",
        },
      ],
    });
    vi.mocked(apiClient.syncOrg).mockResolvedValue({
      synced_departments: 1,
      synced_users: 1,
      disabled_users: 0,
      pii_derived_count: 4,
    });
    vi.mocked(apiClient.updateOrgAccount).mockResolvedValue({
      account_id: "acc-1",
      user_id: "u-1",
      username: "liming",
      system_role: "contributor",
      oidc_subject: "sub_liming",
      status: "disabled",
      created_at: "2026-12-07T00:00:00Z",
    });

    render(
      <Harness>
        <OrgDirectoryPanel />
      </Harness>,
    );

    await screen.findByTestId("org-member-row-u-1");
    expect(screen.getByTestId("account-username-tag-acc-1").textContent).toBe("@liming");

    fireEvent.change(screen.getByTestId("org-sync-textarea"), {
      target: {
        value:
          "name,alias,department,role_title,phone,email\n李明,大明,研发部,架构师,13800001111,liming@example.com",
      },
    });
    fireEvent.click(screen.getByTestId("btn-org-sync-submit"));
    await waitFor(() => expect(apiClient.syncOrg).toHaveBeenCalledTimes(1));
    await screen.findByTestId("org-sync-result");

    fireEvent.click(screen.getByTestId("account-status-switch-acc-1"));
    await waitFor(() =>
      expect(apiClient.updateOrgAccount).toHaveBeenCalledWith("acc-1", { status: "disabled" }),
    );
  });

  it("renders readonly org PII derived fields and items in OrgPiiReadonlyCard", () => {
    const pii: PiiConfig = {
      enabled_for_cloud: true,
      mode: "redact_and_restore",
      builtin_categories: { api_key: true, cn_id_card: true, cn_phone: true, email: true },
      custom_items: [],
      allowlist: [],
      org_derived_fields: { name: true, alias: true, phone: true, email: false },
      org_directory_items: [
        {
          id: "org-1",
          name: "李明（花名）",
          match_type: "exact",
          pattern: "大明",
          placeholder: "[人员_1]",
          source: "org_directory",
          field: "alias",
          enabled: true,
        },
      ],
    };

    render(
      <Harness>
        <OrgPiiReadonlyCard pii={pii} />
      </Harness>,
    );

    expect(screen.getByTestId("org-pii-count").textContent).toBe("1 条");
    expect(screen.getByTestId("org-pii-field-email").textContent).toContain("已停用");
    expect(screen.getByTestId("org-pii-item-org-1").textContent).toContain("李明（花名）");
  });

  it("exports backup, checks archive with revive warnings, and runs restore in BackupRestorePanel", async () => {
    const sha = "a".repeat(64);
    vi.mocked(apiClient.exportBackup).mockResolvedValue({
      archive_sha256: sha,
      filename: "cheeses-backup.tar.gz",
      file_count: 12,
      empty_dir_count: 1,
      size_bytes: 4096,
      created_at: "2026-12-07T00:00:00Z",
    });
    vi.mocked(apiClient.checkBackupRestore).mockResolvedValue({
      archive_sha256: sha,
      manifest: {
        manifest_version: "2.0",
        created_at: "2026-12-07T00:00:00Z",
        cheeses_version: "2.0.0",
        collab_schema_version: "1",
        files: [],
        empty_dirs: ["notes/empty"],
      },
      summary: {
        files_to_replace: 2,
        files_to_add: 1,
        files_to_remove: 0,
        empty_dirs_count: 1,
        source_docs_to_restore: 3,
        source_docs_skipped_existing: 5,
      },
      will_revive_disabled_accounts: ["old-user"],
      will_revive_revoked_tokens: [],
    });
    vi.mocked(apiClient.runBackupRestore).mockResolvedValue({
      restored: true,
      archive_sha256: sha,
      restored_files: 3,
      restored_empty_dirs: 1,
      audit_seq: 42,
    });

    render(
      <Harness>
        <BackupRestorePanel />
      </Harness>,
    );

    fireEvent.click(screen.getByTestId("btn-backup-export"));
    await screen.findByTestId("backup-export-result");
    expect(screen.getByTestId("backup-export-sha256").textContent).toBe(sha);

    const file = new File(["tar-content"], "backup.tar.gz", { type: "application/gzip" });
    fireEvent.change(screen.getByTestId("backup-restore-file-input"), {
      target: { files: [file] },
    });
    fireEvent.click(screen.getByTestId("btn-backup-check"));
    await screen.findByTestId("backup-check-result");
    expect(screen.getByTestId("backup-check-restore-docs").textContent).toBe("3");
    expect(screen.getByTestId("backup-check-skip-docs").textContent).toBe("5");
    expect(screen.getByTestId("backup-check-revive-warning").textContent).toContain("old-user");

    fireEvent.click(screen.getByTestId("btn-backup-run"));
    const confirmBtn = await screen.findByRole("button", { name: "执行恢复" });
    fireEvent.click(confirmBtn);
    await waitFor(() =>
      expect(apiClient.runBackupRestore).toHaveBeenCalledWith({ archive_sha256: sha }),
    );
    await screen.findByTestId("backup-run-result");
  });

  it("verifies audit chain integrity in AuditChainCard", async () => {
    vi.mocked(apiClient.verifyAuditChain).mockResolvedValue({
      valid: false,
      total_entries: 10,
      head_seq: 10,
      head_hash: "deadbeef",
      anchor_seq: 9,
      anchor_hash: "cafebabe",
      broken_seq: 7,
      reason: "hash_mismatch",
    });

    render(
      <Harness>
        <AuditChainCard />
      </Harness>,
    );

    fireEvent.click(screen.getByTestId("btn-verify-audit-chain"));
    await screen.findByTestId("audit-chain-result");
    expect(screen.getByTestId("audit-chain-status-alert").textContent).toContain("seq=7");
  });

  it("hides Owner-only settings menus and blocks direct access for Contributor", async () => {
    vi.mocked(apiClient.getAuthStatus).mockResolvedValue({
      auth_mode: "required",
      authenticated: true,
      needs_bootstrap: false,
      oidc_enabled: false,
      account: { account_id: "acc-1", username: "liming", system_role: "contributor" },
      user: {
        user_id: "u-1",
        name: "李明",
        department_id: "d-1",
        role_title: "架构师",
        email: "liming@example.com",
      },
      steward_domain_ids: [],
    });

    render(
      <Harness>
        <AuthProvider>
          <SettingsLayout
            panel="org"
            onPanelChange={() => undefined}
            onOpenZone={() => undefined}
            onBackToZones={() => undefined}
            onOpenDocument={() => undefined}
          />
        </AuthProvider>
      </Harness>,
    );

    await screen.findByTestId("settings-forbidden");
    expect(screen.queryByTestId("settings-menu-org")).toBeNull();
    expect(screen.queryByTestId("settings-menu-backup")).toBeNull();
    expect(screen.queryByTestId("settings-menu-logs")).toBeNull();
    expect(screen.getByTestId("settings-menu-zones")).not.toBeNull();
    expect(apiClient.listOrgUsers).not.toHaveBeenCalled();
  });
});
