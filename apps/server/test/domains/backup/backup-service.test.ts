import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LOCAL_OWNER_AUTH_CONTEXT } from "@cheeses/shared";
import * as tar from "tar";
import { describe, expect, it, vi } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { AuditChainManager } from "../../../src/core/audit-chain.js";
import * as backupFs from "../../../src/core/backup-fs.js";
import { CollabSqliteEngine } from "../../../src/core/collab-sqlite-ops.js";
import { CommandService } from "../../../src/core/command.js";
import { SqliteFtsReadModelStore } from "../../../src/core/sqlite-store.js";
import { BackupService } from "../../../src/domains/backup/index.js";

describe("BackupService export / check / lossless restore (VAL-12 / AC-R20-01)", () => {
  it("exports, checks, and restores truth+collab while preserving newer notes, .git, and attachments", async () => {
    const vault = createTempVault();
    const collab = CollabSqliteEngine.open(vault.realDir);
    const auditChain = new AuditChainManager(vault.realDir, collab.db);
    const store = new SqliteFtsReadModelStore(vault.realDir);
    const command = new CommandService(vault.realDir, store, collab, auditChain);
    await command.ensureDefaultOntologyFile();

    const emptyDir = path.join(vault.realDir, "空目录");
    fs.mkdirSync(emptyDir, { recursive: true });
    const gitDir = path.join(vault.realDir, ".git");
    fs.mkdirSync(gitDir, { recursive: true });
    fs.writeFileSync(path.join(gitDir, "HEAD"), "ref: refs/heads/main\n");
    fs.writeFileSync(path.join(vault.realDir, "diagram.png"), "PNGDATA");
    fs.writeFileSync(path.join(vault.realDir, "note-a.md"), "# Note A\n原始内容\n");

    await store.rebuildFromDisk({
      cleanDanglingRelations: (ids) => command.cleanDanglingRelations(ids),
    });

    const backupService = new BackupService({
      libraryRealDir: vault.realDir,
      command,
      collab,
      store,
    });

    let capturedArchivePath = "";
    const origExport = backupFs.exportBackupToTempArchive;
    const exportSpy = vi
      .spyOn(backupFs, "exportBackupToTempArchive")
      .mockImplementation(async (p) => {
        const res = await origExport(p);
        capturedArchivePath = res.archivePath;
        return res;
      });
    const exported = await backupService.exportBackup(LOCAL_OWNER_AUTH_CONTEXT);
    exportSpy.mockRestore();
    expect(exported.response.archive_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(exported.response.empty_dir_count).toBeGreaterThanOrEqual(1);
    expect(capturedArchivePath).not.toBe("");
    expect(fs.existsSync(capturedArchivePath)).toBe(false);

    // 删除空目录、修改现有笔记、新增备份后笔记
    fs.rmSync(emptyDir, { recursive: true, force: true });
    fs.writeFileSync(path.join(vault.realDir, "note-a.md"), "# Note A\n备份后修改\n");
    fs.writeFileSync(path.join(vault.realDir, "note-after.md"), "# Note After\n备份后新增\n");

    const checkRes = await backupService.checkRestore(
      exported.archiveBuffer,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(checkRes.archive_sha256).toBe(exported.response.archive_sha256);

    // 错误 sha256 绑定拦截
    await expect(
      backupService.runRestore(exported.archiveBuffer, "0".repeat(64), LOCAL_OWNER_AUTH_CONTEXT),
    ).rejects.toMatchObject({ status: 409, code: "BACKUP_HASH_MISMATCH" });

    // 关闭原 collab 句柄后执行恢复
    collab.close();
    const runRes = await backupService.runRestore(
      exported.archiveBuffer,
      checkRes.archive_sha256,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(runRes.restored).toBe(true);
    expect(runRes.audit_seq).toBeGreaterThanOrEqual(1);

    // 验证空目录补回、备份后新增/修改的笔记及 .git、附件原地保留
    expect(fs.existsSync(emptyDir)).toBe(true);
    expect(fs.readFileSync(path.join(vault.realDir, "note-a.md"), "utf8")).toContain("备份后修改");
    expect(fs.existsSync(path.join(vault.realDir, "note-after.md"))).toBe(true);
    expect(fs.readFileSync(path.join(gitDir, "HEAD"), "utf8")).toContain("refs/heads/main");
    expect(fs.readFileSync(path.join(vault.realDir, "diagram.png"), "utf8")).toBe("PNGDATA");

    // 验证恢复后新 collab 审计链含 backup.restore 且链完整
    const freshCollab = CollabSqliteEngine.open(vault.realDir);
    try {
      const freshAudit = new AuditChainManager(vault.realDir, freshCollab.db);
      expect(freshAudit.verifyChain().valid).toBe(true);
      const row = freshCollab.db
        .prepare("SELECT action_id FROM hash_audit_entries WHERE seq = ?")
        .get(runRes.audit_seq) as { action_id: string } | undefined;
      expect(row?.action_id).toBe("backup.restore");
    } finally {
      freshCollab.close();
    }
  });

  it("rejects malicious symlink archive on checkRestore without modifying vault", async () => {
    const vault = createTempVault();
    const collab = CollabSqliteEngine.open(vault.realDir);
    const auditChain = new AuditChainManager(vault.realDir, collab.db);
    const store = new SqliteFtsReadModelStore(vault.realDir);
    const command = new CommandService(vault.realDir, store, collab, auditChain);
    const backupService = new BackupService({
      libraryRealDir: vault.realDir,
      command,
      collab,
      store,
    });

    const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-evil-tar-"));
    const evilArchive = path.join(os.tmpdir(), `evil-${Date.now()}.tar.gz`);
    try {
      fs.symlinkSync("/etc/passwd", path.join(stageDir, "evil-link"));
      await tar.create({ gzip: true, file: evilArchive, cwd: stageDir }, ["evil-link"]);
      const bytes = fs.readFileSync(evilArchive);
      await expect(
        backupService.checkRestore(bytes, LOCAL_OWNER_AUTH_CONTEXT),
      ).rejects.toMatchObject({ status: 422, code: "BACKUP_INVALID" });
    } finally {
      fs.rmSync(stageDir, { recursive: true, force: true });
      fs.rmSync(evilArchive, { force: true });
      collab.close();
    }
  });
});
