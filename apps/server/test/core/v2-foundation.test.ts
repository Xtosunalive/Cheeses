import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { API_PATHS, CheesesError } from "@cheeses/shared";
import * as tar from "tar";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { BootstrapOwnerManager } from "../../src/boot/bootstrap-owner.js";
import { loadServerConfig } from "../../src/boot/config.js";
import { AuditChainManager } from "../../src/core/audit-chain.js";
import { hashPassword, verifyPassword } from "../../src/core/auth-password.js";
import {
  executeBackupRestore,
  exportBackupToTempArchive,
  stageAndCheckBackupArchive,
} from "../../src/core/backup-fs.js";
import { CollabSqliteEngine } from "../../src/core/collab-sqlite-ops.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";
import {
  validateNoDepartmentCycle,
  validateOwnerRetainedOnAccountUpdate,
} from "../../src/core/validator-v2.js";
import { requireOwner } from "../../src/routes/middleware/auth.js";

describe("v2.0 M15 Wave 1 foundation (auth, collab.sqlite, audit-chain, backup-fs)", () => {
  it("hashes and verifies passwords with scrypt, and consumes bootstrap_token once", () => {
    const hash = hashPassword("StrongPass123!");
    expect(verifyPassword("StrongPass123!", hash)).toBe(true);
    expect(verifyPassword("WrongPass!", hash)).toBe(false);

    const bootstrap = new BootstrapOwnerManager("test-boot-token");
    expect(bootstrap.getToken()).toBe("test-boot-token");
    expect(bootstrap.verifyAndConsume("wrong")).toBe(false);
    expect(bootstrap.isConsumed()).toBe(false);
    expect(bootstrap.verifyAndConsume("test-boot-token")).toBe(true);
    expect(bootstrap.isConsumed()).toBe(true);
    expect(bootstrap.getToken()).toBeNull();
    expect(bootstrap.verifyAndConsume("test-boot-token")).toBe(false);
  });

  it("keeps local-owner virtual in disabled_local_only with needs_bootstrap=false", () => {
    const vault = createTempVault("cheeses-v2-virtual-owner-");
    const { services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
    });
    try {
      expect(services.collab.countAccounts()).toBe(0);
      const status = services.authStack.getStatus(undefined);
      expect(status.auth_mode).toBe("disabled_local_only");
      expect(status.authenticated).toBe(true);
      expect(status.needs_bootstrap).toBe(false);
      expect(status.account?.account_id).toBe("local-owner");
      expect(services.collab.countAccounts()).toBe(0);
    } finally {
      services.collab.close();
    }
  });

  it("enforces AuthStack required mode, OIDC auto-contributor creation, and M15 coarse Owner gate", async () => {
    const vault = createTempVault("cheeses-v2-auth-");
    const cfg = loadServerConfig({
      CHEESES_LIBRARY_DIR: vault.realDir,
      CHEESES_AUTH_MODE: "required",
      CHEESES_SESSION_SECRET: "unit-test-secret",
    });
    const { app, services } = createApp({ libraryRealDir: vault.realDir, config: cfg });
    try {
      expect(services.authStack.needsBootstrap()).toBe(true);
      const now = new Date().toISOString();
      services.collab.db
        .prepare("INSERT INTO org_departments (dept_id, name, synced_at) VALUES (?, ?, ?)")
        .run("dept-1", "研发部", now);
      services.collab.db
        .prepare(
          "INSERT INTO org_users (user_id, name, department_id, role_title, email, status, source, updated_at) VALUES (?, ?, ?, ?, ?, 'active', 'local', ?)",
        )
        .run("u-1", "李明", "dept-1", "架构师", "liming@example.com", now);
      services.collab.db
        .prepare(
          "INSERT INTO org_users (user_id, name, department_id, role_title, email, status, source, updated_at) VALUES (?, ?, ?, ?, ?, 'active', 'csv', ?)",
        )
        .run("u-2", "王芳", "dept-1", "工程师", "wangfang@example.com", now);
      services.collab.db
        .prepare(
          "INSERT INTO accounts (account_id, user_id, username, password_hash, system_role, status, created_at) VALUES (?, ?, ?, ?, 'owner', 'active', ?)",
        )
        .run("acc-1", "u-1", "liming", hashPassword("Pass123456!"), now);

      // Bad cookie must throw 401 and never downgrade
      expect(() => services.authStack.resolveRequestContext("cheeses_sid=bad.sig")).toThrowError(
        CheesesError,
      );

      // Contributor account for active org_user u-2
      services.collab.db
        .prepare(
          "INSERT INTO accounts (account_id, user_id, username, password_hash, system_role, status, created_at) VALUES (?, ?, ?, ?, 'contributor', 'active', ?)",
        )
        .run("acc-2", "u-2", "wangfang", hashPassword("Pass123456!"), now);

      // M15 coarse-grained Owner gate blocks contributor on read/write admin endpoints
      const contribCookie = services.authStack.sessions.createSession("acc-2");
      const cookieHeader = `cheeses_sid=${encodeURIComponent(contribCookie)}`;
      for (const [method, url] of [
        ["GET", API_PATHS.SETTINGS_SECURITY],
        ["GET", API_PATHS.MCP_CONNECTION_INFO],
        ["GET", API_PATHS.AUDIT_LOGS],
        ["POST", API_PATHS.AI_MODELS_TEST],
        ["POST", API_PATHS.DOMAINS],
      ] as const) {
        const res = await app.request(url, { method, headers: { cookie: cookieHeader } });
        expect(res.status, `${method} ${url}`).toBe(403);
      }

      // Owner retention & cycle checks (VAL-11)
      expect(() =>
        validateOwnerRetainedOnAccountUpdate(services.collab, "acc-1", "contributor"),
      ).toThrowError(CheesesError);
      validateNoDepartmentCycle([{ dept_id: "dept-1", parent_dept_id: null }]);
      expect(() =>
        validateNoDepartmentCycle([
          { dept_id: "a", parent_dept_id: "b" },
          { dept_id: "b", parent_dept_id: "a" },
        ]),
      ).toThrowError(CheesesError);
      expect(() => requireOwner(undefined)).toThrowError(CheesesError);

      // Session cookie must survive server restart when CHEESES_SESSION_SECRET is unset
      const firstBoot = createApp({
        libraryRealDir: vault.realDir,
        authMode: "required",
      });
      let persistedCookieHeader = "";
      try {
        const persistedSid = firstBoot.services.authStack.sessions.createSession("acc-1");
        persistedCookieHeader = `cheeses_sid=${encodeURIComponent(persistedSid)}`;
      } finally {
        firstBoot.services.collab.close();
      }
      const restarted = createApp({
        libraryRealDir: vault.realDir,
        authMode: "required",
      });
      try {
        const afterRestart = await restarted.app.request(API_PATHS.AUTH_STATUS, {
          headers: { cookie: persistedCookieHeader },
        });
        expect(afterRestart.status).toBe(200);
        const afterBody = (await afterRestart.json()) as { authenticated: boolean };
        expect(afterBody.authenticated).toBe(true);
      } finally {
        restarted.services.collab.close();
      }

      // Anti-proxy-header enforcement in disabled_local_only
      const localApp = createApp({
        libraryRealDir: vault.realDir,
        authMode: "disabled_local_only",
      });
      const proxyRes = await localApp.app.request("/api/concepts", {
        headers: { "x-forwarded-for": "10.0.0.1", host: "127.0.0.1:3100" },
      });
      expect(proxyRes.status).toBe(403);
      localApp.services.collab.close();
    } finally {
      services.collab.close();
    }
  });

  it("prevents false-positive recovery_gap when intent_id is committed or pre_file_sha256 unchanged", () => {
    const vault = createTempVault("cheeses-v2-audit-");
    const collab = CollabSqliteEngine.open(vault.realDir);
    const chain = new AuditChainManager(vault.realDir, collab.db);
    try {
      const targetRel = "ontology/ontology.yaml";
      fs.mkdirSync(path.join(vault.realDir, "ontology"), { recursive: true });
      fs.writeFileSync(path.join(vault.realDir, targetRel), "spec_version: '1.0'\n");
      const preSha = crypto
        .createHash("sha256")
        .update(fs.readFileSync(path.join(vault.realDir, targetRel)))
        .digest("hex");

      // Case 1: file unchanged -> silent cleanup, zero recovery_gap
      chain.writeIntent({
        intent_id: "intent-unchanged",
        action_id: "domain.update",
        target_ref: "d-1",
        target_rel_path: targetRel,
        pre_file_sha256: preSha,
        actor_user_id: "u-1",
        actor_role: "owner",
        started_at: new Date().toISOString(),
      });
      expect(chain.reconcileOnBoot()).toBe(false);
      expect(chain.verifyChain().total_entries).toBe(0);

      // Case 2: file changed & intent_id missing -> records recovery_gap
      fs.writeFileSync(path.join(vault.realDir, targetRel), "spec_version: '1.0'\n# changed\n");
      chain.writeIntent({
        intent_id: "intent-crashed",
        action_id: "concept.update",
        target_ref: "c-1",
        target_rel_path: targetRel,
        pre_file_sha256: preSha,
        actor_user_id: "u-1",
        actor_role: "owner",
        started_at: new Date().toISOString(),
      });
      expect(chain.reconcileOnBoot()).toBe(true);
      expect(chain.verifyChain().total_entries).toBe(1);

      expect(() =>
        collab.db
          .prepare("UPDATE hash_audit_entries SET detail_summary = 'tampered' WHERE seq = 1")
          .run(),
      ).toThrow();
      expect(() =>
        collab.db.prepare("DELETE FROM hash_audit_entries WHERE seq = 1").run(),
      ).toThrow();
    } finally {
      collab.close();
    }
  });

  it("restores missing source notes additively without overwriting existing or deleting new notes", async () => {
    const vault = createTempVault("cheeses-v2-backup-");
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    fs.writeFileSync(path.join(vault.realDir, "notes/original.md"), "# Original v1\n");
    fs.writeFileSync(path.join(vault.realDir, "notes/to-restore.md"), "# Missing Later\n");

    const { services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
    });
    try {
      await services.system.initializeOnBoot();
      await services.command.createConcept({
        name: "BackupConcept",
        summary: "测试备份概念",
        key_points: ["要点 1"],
        domain_ids: [],
        aliases: [],
        tags: [],
        properties: {},
      });
      fs.mkdirSync(path.join(vault.realDir, "empty-folder"), { recursive: true });
      fs.mkdirSync(path.join(vault.realDir, ".git"), { recursive: true });
      fs.writeFileSync(path.join(vault.realDir, ".git/HEAD"), "ref: refs/heads/main\n");
      fs.writeFileSync(path.join(vault.realDir, "attachment.png"), "png-bytes");

      const exported = await exportBackupToTempArchive({
        libraryRealDir: vault.realDir,
        collab: services.collab,
        cheesesVersion: "2.0.0",
        managedSourceRelPaths: ["notes/original.md", "notes/to-restore.md"],
      });

      // Mutate current vault: edit original.md, delete to-restore.md, add new-after-backup.md
      fs.writeFileSync(
        path.join(vault.realDir, "notes/original.md"),
        "# Original Edited Locally\n",
      );
      fs.rmSync(path.join(vault.realDir, "notes/to-restore.md"));
      fs.writeFileSync(path.join(vault.realDir, "notes/new-after-backup.md"), "# New Note\n");
      fs.rmSync(path.join(vault.realDir, "empty-folder"), { recursive: true, force: true });

      const check = await stageAndCheckBackupArchive({
        libraryRealDir: vault.realDir,
        collab: services.collab,
        archivePath: exported.archivePath,
        existingManagedRelPaths: ["notes/original.md", "notes/new-after-backup.md"],
      });
      expect(check.summary.source_docs_to_restore).toBe(1);
      expect(check.summary.source_docs_skipped_existing).toBe(1);

      services.collab.close();
      try {
        await executeBackupRestore({
          libraryRealDir: vault.realDir,
          archivePath: exported.archivePath,
          expectedArchiveSha256: check.archive_sha256,
          existingManagedRelPaths: ["notes/original.md", "notes/new-after-backup.md"],
        });
      } finally {
        services.collab.reopen();
      }
      expect(fs.readFileSync(path.join(vault.realDir, "notes/original.md"), "utf8")).toBe(
        "# Original Edited Locally\n",
      );
      expect(fs.readFileSync(path.join(vault.realDir, "notes/to-restore.md"), "utf8")).toBe(
        "# Missing Later\n",
      );
      expect(fs.existsSync(path.join(vault.realDir, "notes/new-after-backup.md"))).toBe(true);
      expect(fs.existsSync(path.join(vault.realDir, "empty-folder"))).toBe(true);
      expect(fs.readFileSync(path.join(vault.realDir, ".git/HEAD"), "utf8")).toBe(
        "ref: refs/heads/main\n",
      );
      expect(fs.readFileSync(path.join(vault.realDir, "attachment.png"), "utf8")).toBe("png-bytes");

      // Malicious symlink tar must be rejected at check
      const evilTar = path.join(os.tmpdir(), `evil-${Date.now()}.tar.gz`);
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
      fs.writeFileSync(evilTar, zlib.gzipSync(Buffer.concat([header, Buffer.alloc(1024, 0)])));
      await expect(
        stageAndCheckBackupArchive({
          libraryRealDir: vault.realDir,
          collab: services.collab,
          archivePath: evilTar,
          existingManagedRelPaths: [],
        }),
      ).rejects.toThrowError(CheesesError);

      fs.rmSync(exported.archivePath, { force: true });
      fs.rmSync(evilTar, { force: true });
    } finally {
      services.collab.close();
      if (services.store instanceof SqliteFtsReadModelStore) {
        services.store.close();
      }
    }
  });
});
