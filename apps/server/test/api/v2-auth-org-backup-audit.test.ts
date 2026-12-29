import zlib from "node:zlib";
import { API_PATHS, CheesesError, createErrorEnvelope } from "@cheeses/shared";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { createTempVault } from "../../../../vitest.setup.js";
import { BootstrapOwnerManager } from "../../src/boot/bootstrap-owner.js";
import { loadServerConfig } from "../../src/boot/config.js";
import { AuditChainManager } from "../../src/core/audit-chain.js";
import { AuthStack } from "../../src/core/auth-stack.js";
import { CollabSqliteEngine } from "../../src/core/collab-sqlite-ops.js";
import { CommandService } from "../../src/core/command.js";
import { LocalSecurityManager } from "../../src/core/local-security.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";
import { BackupService } from "../../src/domains/backup/index.js";
import { OrgService } from "../../src/domains/org/index.js";
import { AuditChainService } from "../../src/domains/system/index.js";
import { createAuditRoutes } from "../../src/routes/audit.js";
import { createAuthRoutes } from "../../src/routes/auth.js";
import { createBackupRoutes } from "../../src/routes/backup.js";
import type { AppEnv } from "../../src/routes/helpers.js";
import { createAuthMiddleware } from "../../src/routes/middleware/auth.js";
import { createOrgRoutes } from "../../src/routes/org.js";

function buildTestHarness(authMode: "required" | "disabled_local_only" = "required") {
  const vault = createTempVault();
  const config = loadServerConfig({
    CHEESES_LIBRARY_DIR: vault.realDir,
    CHEESES_AUTH_MODE: authMode,
  });
  const collab = CollabSqliteEngine.open(vault.realDir);
  const auditChain = new AuditChainManager(vault.realDir, collab.db);
  const bootstrapOwner = new BootstrapOwnerManager("test-bootstrap-token");
  const store = new SqliteFtsReadModelStore(vault.realDir);
  const localSecurity = new LocalSecurityManager(vault.realDir);
  const command = new CommandService(vault.realDir, store, collab, auditChain);
  const authStack = new AuthStack({
    config,
    collab,
    bootstrapOwner,
    getStewardDomainIds: () => [],
  });
  const orgService = new OrgService({ collab, auditChain, localSecurity });
  const backupService = new BackupService({
    libraryRealDir: vault.realDir,
    command,
    collab,
    store,
    libraryId: "default",
  });
  const auditChainService = new AuditChainService(auditChain, store);

  const app = new Hono<AppEnv>();
  app.use("*", createAuthMiddleware(authStack));
  app.onError((err, c) => {
    if (err instanceof CheesesError) {
      return c.json(err.toEnvelope(), err.status as ContentfulStatusCode);
    }
    if (err instanceof ZodError) {
      return c.json(createErrorEnvelope("VALIDATION_ERROR", "校验失败"), 422);
    }
    return c.json(createErrorEnvelope("INTERNAL_ERROR", "内部错误"), 500);
  });
  app
    .route("/", createAuthRoutes(authStack, collab, auditChain))
    .route("/", createOrgRoutes(orgService))
    .route("/", createBackupRoutes(backupService))
    .route("/", createAuditRoutes(auditChainService));

  return { app, vault, collab, auditChain, command };
}

describe("v2.0 M15 routes: auth / org / backup / audit", () => {
  it("handles bootstrap-owner, login/logout, RBAC 401/403, org sync, backup export/check, and audit verify", async () => {
    const { app, collab, command, auditChain } = buildTestHarness("required");
    await command.ensureDefaultOntologyFile();

    try {
      // 1. 未登录状态检查
      const status1 = await app.request(API_PATHS.AUTH_STATUS);
      expect(status1.status).toBe(200);
      const statusJson1 = (await status1.json()) as {
        needs_bootstrap: boolean;
        authenticated: boolean;
      };
      expect(statusJson1.needs_bootstrap).toBe(true);
      expect(statusJson1.authenticated).toBe(false);

      // 受保护路由 401
      expect((await app.request(API_PATHS.ORG_USERS)).status).toBe(401);
      expect((await app.request(API_PATHS.AUDIT_CHAIN_VERIFY)).status).toBe(401);

      // 错误 bootstrap_token 403
      const badBoot = await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          bootstrap_token: "wrong-token",
          username: "owner1",
          password: "Password123!",
          name: "主管理员",
        }),
      });
      expect(badBoot.status).toBe(403);

      // 正确 bootstrap-owner
      const goodBoot = await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          bootstrap_token: "test-bootstrap-token",
          username: "owner1",
          password: "Password123!",
          name: "主管理员",
          email: "owner1@example.com",
        }),
      });
      expect(goodBoot.status).toBe(200);
      const ownerCookie = goodBoot.headers.get("set-cookie")!.split(";")[0]!;

      // 组织同步 + 创建 Contributor 账号
      const syncRes = await app.request(API_PATHS.ORG_SYNC, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({
          format: "json",
          payload: {
            users: [
              {
                external_ref: "u-contrib",
                name: "张敏",
                department: "研发部",
                role_title: "开发",
                email: "zhangmin@example.com",
              },
            ],
          },
        }),
      });
      expect(syncRes.status).toBe(200);

      const usersRes = await app.request(API_PATHS.ORG_USERS, {
        headers: { cookie: ownerCookie },
      });
      const usersJson = (await usersRes.json()) as { users: { user_id: string; name: string }[] };
      const contribUser = usersJson.users.find((u) => u.name === "张敏")!;

      const createAccRes = await app.request(API_PATHS.ORG_ACCOUNTS, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({
          user_id: contribUser.user_id,
          username: "zhangmin",
          password: "Password123!",
          system_role: "contributor",
        }),
      });
      expect(createAccRes.status).toBe(200);

      // Contributor 登录并验证 403 拦截
      const loginRes = await app.request(API_PATHS.AUTH_LOGIN, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "zhangmin", password: "Password123!" }),
      });
      expect(loginRes.status).toBe(200);
      const contribCookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;

      expect(
        (
          await app.request(API_PATHS.AUDIT_CHAIN_VERIFY, {
            headers: { cookie: contribCookie },
          })
        ).status,
      ).toBe(403);

      // 分级操作记录：Contributor 只看本人；Owner 看全库；AI 身份和匿名不可见。
      auditChain.appendAndFlush({
        actorUserId: contribUser.user_id,
        actorRole: "contributor",
        actionId: "concept.update_l1",
        riskTier: "L1",
        targetRef: "c-own",
        outcome: "ok",
        detailSummary: "本人操作",
      });
      auditChain.appendAndFlush({
        actorUserId: "u-other",
        actorRole: "contributor",
        actionId: "concept.update_l1",
        riskTier: "L1",
        targetRef: "c-other",
        outcome: "ok",
        detailSummary: "他人操作",
      });
      const contributorEntries = await app.request(`${API_PATHS.AUDIT_ENTRIES}?limit=50`, {
        headers: { cookie: contribCookie },
      });
      expect(contributorEntries.status).toBe(200);
      const contributorAudit = (await contributorEntries.json()) as {
        items: Array<{ actor_user_id: string }>;
        scope: string;
      };
      expect(contributorAudit.scope).toBe("actor_only");
      expect(contributorAudit.items.map((item) => item.actor_user_id)).toEqual([
        contribUser.user_id,
      ]);

      // Owner 导出备份并 pre-check
      const exportRes = await app.request(API_PATHS.BACKUP_EXPORT, {
        method: "POST",
        headers: { cookie: ownerCookie },
      });
      expect(exportRes.status).toBe(200);
      const exportedSha = exportRes.headers.get("x-archive-sha256");
      expect(exportedSha).toMatch(/^[0-9a-f]{64}$/);
      const archiveBuf = await exportRes.arrayBuffer();

      // v2.1 M19（ARE CREDENTIAL_ISOLATION，契约 07 §2.5）：整包导出产物零密钥模式、
      // 零本机绝对路径——解包字节流上做子串级断言（tar 头与文件内容均为可读文本形态；
      // .env / local-security.json 等明文密钥文件由导出排除清单结构性隔离）。
      const archiveText = zlib.gunzipSync(Buffer.from(archiveBuf)).toString("latin1");
      const forbidden: readonly [string, RegExp][] = [
        ["本机绝对路径 /Users/", /\/Users\//],
        ["本机绝对路径 /home/", /\/home\//],
        ["OpenAI 风格密钥", /sk-[A-Za-z0-9]{20,}/],
        ["AWS AccessKey", /AKIA[0-9A-Z]{16}/],
        ["GitHub token", /gh[pousr]_[A-Za-z0-9]{30,}/],
        ["Slack token", /xoxb-[0-9A-Za-z-]{20,}/],
        ["私钥块", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
      ];
      for (const [label, pattern] of forbidden) {
        expect(pattern.test(archiveText), `导出包命中 ${label}`).toBe(false);
      }

      const checkRes = await app.request(API_PATHS.BACKUP_RESTORE_CHECK, {
        method: "POST",
        headers: { cookie: ownerCookie, "content-type": "application/octet-stream" },
        body: archiveBuf,
      });
      expect(checkRes.status).toBe(200);

      // Owner 校验审计链完整性
      const verifyRes = await app.request(API_PATHS.AUDIT_CHAIN_VERIFY, {
        headers: { cookie: ownerCookie },
      });
      expect(verifyRes.status).toBe(200);
      const verifyJson = (await verifyRes.json()) as { valid: boolean; total_entries: number };
      expect(verifyJson.valid).toBe(true);
      expect(verifyJson.total_entries).toBeGreaterThanOrEqual(3);

      const ownerEntriesRes = await app.request(`${API_PATHS.AUDIT_ENTRIES}?limit=50`, {
        headers: { cookie: ownerCookie },
      });
      expect(ownerEntriesRes.status).toBe(200);
      const ownerAudit = (await ownerEntriesRes.json()) as {
        total: number;
        scope: string;
        items: Array<{ actor_user_id: string }>;
      };
      expect(ownerAudit.scope).toBe("owner_all");
      expect(ownerAudit.total).toBeGreaterThanOrEqual(2);
      expect(ownerAudit.items.some((item) => item.actor_user_id === "u-other")).toBe(true);

      // 登出后原 Cookie 失效
      await app.request(API_PATHS.AUTH_LOGOUT, {
        method: "POST",
        headers: { cookie: ownerCookie },
      });
      expect(
        (await app.request(API_PATHS.ORG_USERS, { headers: { cookie: ownerCookie } })).status,
      ).toBe(401);
    } finally {
      collab.close();
    }
  });

  it("blocks proxy headers in disabled_local_only mode with 403", async () => {
    const { app, collab } = buildTestHarness("disabled_local_only");
    try {
      const res = await app.request(API_PATHS.AUTH_STATUS, {
        headers: { "x-forwarded-for": "10.0.0.1" },
      });
      expect(res.status).toBe(403);
    } finally {
      collab.close();
    }
  });

  it("keeps OIDC disabled by default in v2.0 (oidc_enabled=false and 404 on /oidc/*)", async () => {
    const { app, collab } = buildTestHarness("required");
    try {
      const statusRes = await app.request(API_PATHS.AUTH_STATUS);
      expect(statusRes.status).toBe(200);
      const statusJson = (await statusRes.json()) as { oidc_enabled: boolean };
      expect(statusJson.oidc_enabled).toBe(false);

      const loginRes = await app.request(API_PATHS.AUTH_OIDC_LOGIN);
      expect(loginRes.status).toBe(404);

      const callbackRes = await app.request(API_PATHS.AUTH_OIDC_CALLBACK);
      expect(callbackRes.status).toBe(404);
    } finally {
      collab.close();
    }
  });
});
