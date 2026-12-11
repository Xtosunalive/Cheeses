import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import {
  API_PATHS,
  AuditChainVerifyResponseSchema,
  AuthSessionResponseSchema,
  AuthStatusResponseSchema,
  BackupRestoreCheckResponseSchema,
  BackupRestoreRunResponseSchema,
  ConceptWriteResponseSchema,
  ListOrgDepartmentsResponseSchema,
  ListOrgUsersResponseSchema,
  OrgSyncResponseSchema,
  ScanLibraryResponseSchema,
} from "../../packages/shared/src/index.js";
import {
  ApiClient,
  assertCollabTablesPresent,
  buildAuthModeExtraEnv,
  openCollabSqlite,
  seedChangeProposalInCollab,
} from "./api-e2e-context.js";
import { expect, test } from "./browser-helpers.js";
import {
  type IsolatedServerHandle,
  createIsolatedVault,
  startIsolatedServer,
  writeTextFile,
} from "./fixtures.js";
import {
  type MockLlmEndpoint,
  buildChatCompletion,
  buildMockAiEnvForTasks,
  startMockLlmEndpoint,
} from "./m8-fixtures.js";

const requireFromServer = createRequire(
  path.join(import.meta.dirname, "../../apps/server/src/app.js"),
);
const tar = requireFromServer("tar") as {
  create(
    options: { gzip?: boolean; file: string; cwd?: string },
    fileList: string[],
  ): Promise<void>;
};

/**
 * v2.0 M15 隔离端到端套件（剧本 17–18 / AC-R15-01~03 / AC-R20-01）：
 * - 全部使用 `os.tmpdir()` 隔离库与随机空闲端口，绝不触碰用户真实目录；
 * - 覆盖服务化认证（`bootstrap_token`、坏凭据 `401` 不降级、`disabled_local_only` 反代头 `403` 与虚拟 `local-owner`）；
 * - 覆盖组织 CSV 导入自动派生只读 `org_directory` PII 词源与云端 AI 发现 0 明文出域；
 * - 覆盖整包 `tar@^8 + sha256` 备份、恶意包 `check` 拦截、`change_proposals` 恢复保留、
 *   原始笔记「只补不删不覆盖」与 `.git / 附件` 原地保留，以及哈希审计链完整性校验。
 */

test.describe("cheeses v2.0 M15 E2E（剧本 17–18：服务化认证、组织 PII 与整包无损容灾）", () => {
  test("剧本 17①：required 引导 bootstrap_token、坏凭据 401、disabled_local_only 代理头 403 与虚拟 local-owner", async () => {
    // 1. disabled_local_only on loopback: virtual local-owner, needs_bootstrap=false, proxy headers -> 403
    const localVault = createIsolatedVault({ seedNotes: false, seedInitialConcept: false });
    let localServer: IsolatedServerHandle | undefined;
    try {
      localServer = await startIsolatedServer({
        vaultDir: localVault.dir,
        extraEnv: buildAuthModeExtraEnv({ authMode: "disabled_local_only" }),
      });
      const localApi = new ApiClient(localServer.baseUrl, localVault);
      const status = await localApi.expectSuccess(
        "GET",
        API_PATHS.AUTH_STATUS,
        AuthStatusResponseSchema,
      );
      expect(status.auth_mode).toBe("disabled_local_only");
      expect(status.authenticated).toBe(true);
      expect(status.needs_bootstrap).toBe(false);
      expect(status.account?.account_id).toBe("local-owner");

      // Virtual local-owner must NOT be persisted in collab.sqlite
      assertCollabTablesPresent(localVault.dir);
      const db = openCollabSqlite(localVault.dir, true);
      try {
        const accCount = db.prepare("SELECT COUNT(*) AS cnt FROM accounts").get() as {
          cnt: number;
        };
        const userCount = db.prepare("SELECT COUNT(*) AS cnt FROM org_users").get() as {
          cnt: number;
        };
        expect(accCount.cnt).toBe(0);
        expect(userCount.cnt).toBe(0);
      } finally {
        db.close();
      }

      // Proxy headers in disabled_local_only must return 403
      await localApi.expectError("GET", API_PATHS.CONCEPTS, 403, undefined, undefined, {
        headers: { "x-forwarded-for": "10.0.0.1" },
      });
      await localApi.expectError("GET", API_PATHS.CONCEPTS, 403, undefined, undefined, {
        headers: { forwarded: "for=10.0.0.1" },
      });
    } finally {
      await localServer?.stop();
      localVault.cleanup();
    }

    // 2. required mode: bootstrap_token, 401 on bad cookie/unauthenticated write
    const reqVault = createIsolatedVault({ seedNotes: false, seedInitialConcept: false });
    let reqServer: IsolatedServerHandle | undefined;
    const bootstrapToken = "e2e-bootstrap-token-2026";
    try {
      reqServer = await startIsolatedServer({
        vaultDir: reqVault.dir,
        extraEnv: buildAuthModeExtraEnv({
          authMode: "required",
          bootstrapToken,
        }),
      });
      const client = new ApiClient(reqServer.baseUrl, reqVault);

      const preStatus = await client.expectSuccess(
        "GET",
        API_PATHS.AUTH_STATUS,
        AuthStatusResponseSchema,
      );
      expect(preStatus.auth_mode).toBe("required");
      expect(preStatus.authenticated).toBe(false);
      expect(preStatus.needs_bootstrap).toBe(true);

      // Unauthenticated write -> 401
      await client.expectError("POST", API_PATHS.CONCEPTS, 401, {
        name: "UnauthorizedConcept",
        summary: "未登录拦截",
        key_points: ["1"],
      });

      // Forged cookie -> 401 (never downgrades)
      client.setCookie("cheeses_sid=forged.invalid.signature");
      await client.expectError("GET", API_PATHS.CONCEPTS, 401);
      client.setCookie(undefined);

      // Wrong bootstrap_token -> rejected
      const badBoot = await client.request("POST", API_PATHS.AUTH_BOOTSTRAP_OWNER, {
        bootstrap_token: "wrong-token",
        username: "owner1",
        password: "OwnerPass123!",
        name: "初始所有者",
        email: "owner1@example.com",
      });
      expect([401, 403]).toContain(badBoot.status);

      // Valid bootstrap_token -> 200/201 + cookie set + token consumed
      const booted = await client.expectSuccess(
        "POST",
        API_PATHS.AUTH_BOOTSTRAP_OWNER,
        AuthSessionResponseSchema,
        {
          bootstrap_token: bootstrapToken,
          username: "owner1",
          password: "OwnerPass123!",
          name: "初始所有者",
          email: "owner1@example.com",
        },
        [200, 201],
        { captureSetCookie: true },
      );
      expect(booted.account.system_role).toBe("owner");
      expect(client.getCookie()).toBeTruthy();

      const postStatus = await client.expectSuccess(
        "GET",
        API_PATHS.AUTH_STATUS,
        AuthStatusResponseSchema,
      );
      expect(postStatus.authenticated).toBe(true);
      expect(postStatus.needs_bootstrap).toBe(false);
    } finally {
      await reqServer?.stop();
      reqVault.cleanup();
    }
  });

  test("剧本 17②–④：Contributor 403 越权拦截、组织 CSV 导入自动派生 PII 与云端 0 明文出域", async () => {
    const vault = createIsolatedVault({ seedNotes: false, seedInitialConcept: false });
    writeTextFile(
      vault.dir,
      "notes/org-meeting.md",
      [
        "---",
        "tags: [架构]",
        "---",
        "# 架构评审纪要",
        "",
        "由 大明 牵头推进 [[服务化认证]] 改造，紧急联系电话 13800138000。",
        "",
      ].join("\n"),
    );

    let mockLlm: MockLlmEndpoint | undefined;
    let server: IsolatedServerHandle | undefined;
    const bootstrapToken = "e2e-org-bootstrap-token";

    try {
      mockLlm = await startMockLlmEndpoint();
      mockLlm.setResponseScript(() => ({
        status: 200,
        body: buildChatCompletion(
          JSON.stringify({
            candidates: [
              {
                name: "服务化认证",
                aliases: [],
                summary: "由 [REDACTED_ORG_ALIAS]（[REDACTED_PHONE]）牵头推进的认证体系。",
                key_points: ["统一认证与 RBAC 鉴权"],
                evidence: [
                  {
                    doc_path: "notes/org-meeting.md",
                    line_no: 6,
                    excerpt:
                      "由 [REDACTED_ORG_ALIAS] 牵头推进 [[服务化认证]] 改造，紧急联系电话 [REDACTED_PHONE]。",
                  },
                ],
              },
            ],
          }),
        ),
      }));

      server = await startIsolatedServer({
        vaultDir: vault.dir,
        extraEnv: {
          ...buildAuthModeExtraEnv({
            authMode: "required",
            bootstrapToken,
          }),
          ...buildMockAiEnvForTasks(mockLlm, ["discovery"], {
            endpoint: mockLlm.cloudBaseUrl ? "cloud" : "loopback",
          }),
        },
      });

      const ownerApi = new ApiClient(server.baseUrl, vault);
      await ownerApi.expectSuccess(
        "POST",
        API_PATHS.AUTH_BOOTSTRAP_OWNER,
        AuthSessionResponseSchema,
        {
          bootstrap_token: bootstrapToken,
          username: "owner",
          password: "OwnerPass123!",
          name: "主理人",
          email: "owner@example.com",
        },
        [200, 201],
        { captureSetCookie: true },
      );

      // Import org CSV containing 李明（花名大明，研发部，架构师）
      const csvPayload = [
        "external_ref,employee_code,name,aliases,department,role_title,email,phone,status",
        "emp-101,E101,李明,大明,研发部,架构师,liming@example.com,13800138000,active",
        "emp-102,E102,王芳,,研发部,工程师,wangfang@example.com,13900139000,active",
      ].join("\n");

      const syncRes = await ownerApi.expectSuccess(
        "POST",
        API_PATHS.ORG_SYNC,
        OrgSyncResponseSchema,
        { format: "csv", payload: csvPayload },
        [200, 201],
      );
      expect(syncRes.synced_users).toBeGreaterThanOrEqual(2);
      expect(syncRes.pii_derived_count).toBeGreaterThanOrEqual(2);

      const usersRes = await ownerApi.expectSuccess(
        "GET",
        API_PATHS.ORG_USERS,
        ListOrgUsersResponseSchema,
      );
      expect(usersRes.users.some((u) => u.name === "李明" && u.aliases.includes("大明"))).toBe(
        true,
      );

      const deptsRes = await ownerApi.expectSuccess(
        "GET",
        API_PATHS.ORG_DEPARTMENTS,
        ListOrgDepartmentsResponseSchema,
      );
      expect(deptsRes.departments.some((d) => d.name === "研发部")).toBe(true);

      // Create contributor account for 王芳 and verify 403 on admin endpoints
      const wfUser = usersRes.users.find((u) => u.name === "王芳");
      expect(wfUser).toBeDefined();
      await ownerApi.request("POST", API_PATHS.ORG_ACCOUNTS, {
        user_id: wfUser?.user_id,
        username: "wangfang",
        password: "ContribPass123!",
        system_role: "contributor",
      });

      const contribApi = new ApiClient(server.baseUrl, vault);
      await contribApi.expectSuccess(
        "POST",
        API_PATHS.AUTH_LOGIN,
        AuthSessionResponseSchema,
        { username: "wangfang", password: "ContribPass123!" },
        [200],
        { captureSetCookie: true },
      );

      for (const [method, route] of [
        ["GET", API_PATHS.SETTINGS_SECURITY],
        ["GET", API_PATHS.MCP_CONNECTION_INFO],
        ["GET", API_PATHS.AUDIT_LOGS],
        ["POST", API_PATHS.AI_MODELS_TEST],
        ["POST", API_PATHS.BACKUP_EXPORT],
      ] as const) {
        await contribApi.expectError(method, route, 403);
      }

      // Trigger cloud discovery as Owner and verify zero plaintext leak of 大明 / 13800138000
      const scanRes = await ownerApi.expectSuccess(
        "POST",
        API_PATHS.LIBRARY_SCAN,
        ScanLibraryResponseSchema,
        {},
      );
      expect(scanRes.scanned_docs).toBeGreaterThanOrEqual(1);
      await ownerApi.request("POST", API_PATHS.AI_DISCOVERY_RUN, {
        scope: "all",
      });
      for (const req of mockLlm.requests) {
        const bodyStr = req.rawBody;
        expect(bodyStr).not.toContain("大明");
        expect(bodyStr).not.toContain("13800138000");
      }
    } finally {
      await server?.stop();
      await mockLlm?.stop();
      vault.cleanup();
    }
  });

  test("剧本 18：整包 tar@^8+sha256 备份、恶意包拦截、change_proposals 与原始笔记无损恢复及审计链核验", async () => {
    const vault = createIsolatedVault({ seedNotes: false, seedInitialConcept: false });
    const tmpArchiveDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-e2e-backup-"));

    // Seed original notes, empty dir, .git, and non-.md attachment
    writeTextFile(vault.dir, "notes/original.md", "# Original Note v1\n\n初始正文。\n");
    writeTextFile(vault.dir, "notes/deleted-later.md", "# Will Be Deleted\n\n待恢复补回。\n");
    fs.mkdirSync(path.join(vault.dir, "empty-folder"), { recursive: true });
    fs.mkdirSync(path.join(vault.dir, ".git"), { recursive: true });
    fs.writeFileSync(path.join(vault.dir, ".git/HEAD"), "ref: refs/heads/main\n", "utf8");
    fs.mkdirSync(path.join(vault.dir, "attachments"), { recursive: true });
    fs.writeFileSync(path.join(vault.dir, "attachments/diagram.png"), "png-binary-fixture");

    let server: IsolatedServerHandle | undefined;
    const bootstrapToken = "e2e-backup-bootstrap-token";

    try {
      server = await startIsolatedServer({
        vaultDir: vault.dir,
        extraEnv: buildAuthModeExtraEnv({
          authMode: "required",
          bootstrapToken,
        }),
      });

      const ownerApi = new ApiClient(server.baseUrl, vault);
      const booted = await ownerApi.expectSuccess(
        "POST",
        API_PATHS.AUTH_BOOTSTRAP_OWNER,
        AuthSessionResponseSchema,
        {
          bootstrap_token: bootstrapToken,
          username: "backup_owner",
          password: "BackupOwner123!",
          name: "容灾负责人",
          email: "backup@example.com",
        },
        [200, 201],
        { captureSetCookie: true },
      );

      // Scan notes and create a confirmed concept
      await ownerApi.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema, {});
      const conceptRes = await ownerApi.expectSuccess(
        "POST",
        API_PATHS.CONCEPTS,
        ConceptWriteResponseSchema,
        {
          name: "BackupTargetConcept",
          summary: "用于验证整包备份与恢复的概念。",
          key_points: ["保留 collab.sqlite 与概念真身"],
        },
      );

      // M15 fixture: seed a ChangeProposal directly into .cheeses/collab.sqlite
      const proposalId = "prop-m15-backup-001";
      seedChangeProposalInCollab(vault.dir, {
        proposalId,
        targetId: conceptRes.concept.id,
        actionId: "concept.update",
        submitterUserId: booted.user.user_id,
      });

      // Export whole-archive backup (.tar.gz)
      const exportRaw = await ownerApi.requestRaw("POST", API_PATHS.BACKUP_EXPORT);
      expect(exportRaw.status).toBe(200);
      const archiveBytes = exportRaw.bytes;
      expect(archiveBytes.length).toBeGreaterThan(100);

      // Reject malicious symlink tar at /api/backup/restore/check
      const header = Buffer.alloc(512, 0);
      header.write("escape", 0, 6, "utf8");
      header.write("0000777\0", 100, 8, "ascii");
      header.write("0000000\0", 108, 8, "ascii");
      header.write("0000000\0", 116, 8, "ascii");
      header.write(`${"0".padStart(11, "0")}\0`, 124, 12, "ascii");
      header.write(
        `${Math.floor(Date.now() / 1000)
          .toString(8)
          .padStart(11, "0")}\0`,
        136,
        12,
        "ascii",
      );
      header.fill(0x20, 148, 156);
      header.write("2", 156, 1, "ascii");
      header.write("../outside/secret.txt", 157, 21, "utf8");
      header.write("ustar\0", 257, 6, "ascii");
      header.write("00", 263, 2, "ascii");
      let checksum = 0;
      for (let i = 0; i < 512; i += 1) checksum += header[i] ?? 0;
      header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
      const evilBytes = zlib.gzipSync(Buffer.concat([header, Buffer.alloc(1024, 0)]));

      const evilForm = new FormData();
      evilForm.append("file", new Blob([evilBytes], { type: "application/gzip" }), "evil.tar.gz");
      const evilCheck = await ownerApi.requestRaw("POST", API_PATHS.BACKUP_RESTORE_CHECK, {
        body: evilForm,
      });
      expect(evilCheck.status).toBe(422);

      // Mutate current vault:
      // - delete empty-folder/
      // - delete notes/deleted-later.md
      // - delete seeded change_proposals row in collab.sqlite
      // - modify notes/original.md AND add notes/after-backup.md (must NOT be overwritten/deleted!)
      fs.rmSync(path.join(vault.dir, "empty-folder"), { recursive: true, force: true });
      fs.rmSync(path.join(vault.dir, "notes/deleted-later.md"));
      fs.writeFileSync(
        path.join(vault.dir, "notes/original.md"),
        "# Original Note v2 (Edited After Backup)\n",
        "utf8",
      );
      fs.writeFileSync(
        path.join(vault.dir, "notes/after-backup.md"),
        "# New Note Added After Backup\n",
        "utf8",
      );
      const dbMut = openCollabSqlite(vault.dir, false);
      try {
        dbMut.prepare("DELETE FROM change_proposals WHERE proposal_id = ?").run(proposalId);
      } finally {
        dbMut.close();
      }

      // Upload valid backup to check -> get archive_sha256
      const checkForm = new FormData();
      checkForm.append(
        "file",
        new Blob([new Uint8Array(archiveBytes)], { type: "application/gzip" }),
        "backup.tar.gz",
      );
      const checkRaw = await ownerApi.requestRaw("POST", API_PATHS.BACKUP_RESTORE_CHECK, {
        body: checkForm,
      });
      expect(checkRaw.status).toBe(200);
      const checkParsed = BackupRestoreCheckResponseSchema.parse(
        JSON.parse(checkRaw.bytes.toString("utf8")),
      );
      expect(checkParsed.summary.source_docs_to_restore).toBe(1);
      expect(checkParsed.summary.source_docs_skipped_existing).toBe(1);

      // Run restore bound to archive_sha256
      const runForm = new FormData();
      runForm.append(
        "file",
        new Blob([new Uint8Array(archiveBytes)], { type: "application/gzip" }),
        "backup.tar.gz",
      );
      runForm.append("archive_sha256", checkParsed.archive_sha256);
      const runRaw = await ownerApi.requestRaw("POST", API_PATHS.BACKUP_RESTORE_RUN, {
        body: runForm,
      });
      expect(runRaw.status).toBe(200);
      const runParsed = BackupRestoreRunResponseSchema.parse(
        JSON.parse(runRaw.bytes.toString("utf8")),
      );
      expect(runParsed.restored).toBe(true);

      // Verify lossless restore invariants (VAL-12):
      // 1) Missing empty dir & deleted note restored
      expect(fs.existsSync(path.join(vault.dir, "empty-folder"))).toBe(true);
      expect(fs.readFileSync(path.join(vault.dir, "notes/deleted-later.md"), "utf8")).toContain(
        "# Will Be Deleted",
      );
      // 2) Existing modified note & newly added note untouched
      expect(fs.readFileSync(path.join(vault.dir, "notes/original.md"), "utf8")).toBe(
        "# Original Note v2 (Edited After Backup)\n",
      );
      expect(fs.existsSync(path.join(vault.dir, "notes/after-backup.md"))).toBe(true);
      // 3) .git & non-.md attachment preserved in place
      expect(fs.readFileSync(path.join(vault.dir, ".git/HEAD"), "utf8")).toBe(
        "ref: refs/heads/main\n",
      );
      expect(fs.readFileSync(path.join(vault.dir, "attachments/diagram.png"), "utf8")).toBe(
        "png-binary-fixture",
      );
      // 4) collab.sqlite change_proposals fixture restored
      const dbAfter = openCollabSqlite(vault.dir, true);
      try {
        const row = dbAfter
          .prepare("SELECT proposal_id, status FROM change_proposals WHERE proposal_id = ?")
          .get(proposalId) as { proposal_id: string; status: string } | undefined;
        expect(row?.proposal_id).toBe(proposalId);
      } finally {
        dbAfter.close();
      }

      // 5) Restored collab.sqlite stripped auth_sessions (VAL-12), so Owner re-authenticates and verifies hash audit chain
      await ownerApi.expectSuccess(
        "POST",
        API_PATHS.AUTH_LOGIN,
        AuthSessionResponseSchema,
        {
          username: "backup_owner",
          password: "BackupOwner123!",
        },
        [200],
        { captureSetCookie: true },
      );

      const verifyRes = await ownerApi.expectSuccess(
        "GET",
        API_PATHS.AUDIT_CHAIN_VERIFY,
        AuditChainVerifyResponseSchema,
      );
      expect(verifyRes.valid).toBe(true);
      expect(verifyRes.total_entries).toBeGreaterThanOrEqual(1);
    } finally {
      fs.rmSync(tmpArchiveDir, { recursive: true, force: true });
      await server?.stop();
      vault.cleanup();
    }
  });
});
