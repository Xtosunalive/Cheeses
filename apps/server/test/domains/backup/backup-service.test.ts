import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { LOCAL_OWNER_AUTH_CONTEXT } from "@cheeses/shared";
import { describe, expect, it, vi } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { AuditChainManager } from "../../../src/core/audit-chain.js";
import * as backupFs from "../../../src/core/backup-fs.js";
import { CollabSqliteEngine } from "../../../src/core/collab-sqlite-ops.js";
import { CommandService } from "../../../src/core/command.js";
import { SqliteFtsReadModelStore } from "../../../src/core/sqlite-store.js";
import { BackupService } from "../../../src/domains/backup/index.js";

function buildSymlinkTarGz(entryName: string, linkTarget: string): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(entryName, 0, Math.min(entryName.length, 100), "utf8");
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
  header.write("2", 156, 1, "ascii"); // POSIX ustar SymbolicLink
  header.write(linkTarget, 157, Math.min(linkTarget.length, 100), "utf8");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let checksum = 0;
  for (let i = 0; i < 512; i += 1) checksum += header[i] ?? 0;
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return zlib.gzipSync(Buffer.concat([header, Buffer.alloc(1024, 0)]));
}

describe("BackupService export / check / lossless restore (VAL-12 / AC-R20-01)", () => {
  it("exports, checks, and restores truth+collab while preserving newer notes, .git, and attachments", async () => {
    const vault = createTempVault();
    const collab = CollabSqliteEngine.open(vault.realDir);
    const auditChain = new AuditChainManager(vault.realDir, collab.db);
    const store = new SqliteFtsReadModelStore(vault.realDir);
    const command = new CommandService(vault.realDir, store, collab, auditChain);
    try {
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
        libraryId: "default",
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

      const unchangedCheck = await backupService.checkRestore(
        exported.archiveBuffer,
        LOCAL_OWNER_AUTH_CONTEXT,
      );
      expect(unchangedCheck.summary.files_to_replace).toBe(0);
      expect(unchangedCheck.summary.files_to_add).toBe(0);
      expect(unchangedCheck.summary.files_to_remove).toBe(0);

      fs.unlinkSync(path.join(vault.realDir, "ontology/ontology.yaml"));
      fs.mkdirSync(path.join(vault.realDir, "ontology/ontology.yaml"));
      const typeConflictCheck = await backupService.checkRestore(
        exported.archiveBuffer,
        LOCAL_OWNER_AUTH_CONTEXT,
      );
      expect(typeConflictCheck.summary.files_to_replace).toBe(1);
      fs.rmdirSync(path.join(vault.realDir, "ontology/ontology.yaml"));

      // 删除空目录、修改现有笔记、新增备份后笔记
      fs.rmSync(emptyDir, { recursive: true, force: true });
      fs.writeFileSync(path.join(vault.realDir, "ontology/ontology.yaml"), "# 修改后的本体\n");
      fs.writeFileSync(path.join(vault.realDir, "note-a.md"), "# Note A\n备份后修改\n");
      fs.writeFileSync(path.join(vault.realDir, "note-after.md"), "# Note After\n备份后新增\n");

      const checkRes = await backupService.checkRestore(
        exported.archiveBuffer,
        LOCAL_OWNER_AUTH_CONTEXT,
      );
      expect(checkRes.archive_sha256).toBe(exported.response.archive_sha256);
      expect(checkRes.summary.files_to_replace).toBe(1);

      // 错误 sha256 绑定拦截
      await expect(
        backupService.runRestore(exported.archiveBuffer, "0".repeat(64), LOCAL_OWNER_AUTH_CONTEXT),
      ).rejects.toMatchObject({ status: 409, code: "BACKUP_HASH_MISMATCH" });

      const runRes = await backupService.runRestore(
        exported.archiveBuffer,
        checkRes.archive_sha256,
        LOCAL_OWNER_AUTH_CONTEXT,
      );
      expect(runRes.restored).toBe(true);
      expect(runRes.audit_seq).toBeGreaterThanOrEqual(1);

      // 验证空目录补回、备份后新增/修改的笔记及 .git、附件原地保留
      expect(fs.existsSync(emptyDir)).toBe(true);
      expect(fs.readFileSync(path.join(vault.realDir, "note-a.md"), "utf8")).toContain(
        "备份后修改",
      );
      expect(fs.existsSync(path.join(vault.realDir, "note-after.md"))).toBe(true);
      expect(fs.readFileSync(path.join(gitDir, "HEAD"), "utf8")).toContain("refs/heads/main");
      expect(fs.readFileSync(path.join(vault.realDir, "diagram.png"), "utf8")).toBe("PNGDATA");

      // 验证恢复后 collab 审计链含 backup.restore 且链完整
      collab.close();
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
    } finally {
      collab.close();
      store.close();
    }
  });

  it.each(["first rejection", "new concept"])(
    "reports the file removed by restoring a backup taken before the %s",
    async (change) => {
      const vault = createTempVault();
      const collab = CollabSqliteEngine.open(vault.realDir);
      const store = new SqliteFtsReadModelStore(vault.realDir);
      const audit = new AuditChainManager(vault.realDir, collab.db);
      const command = new CommandService(vault.realDir, store, collab, audit);
      const service = new BackupService({
        libraryRealDir: vault.realDir,
        command,
        collab,
        store,
        libraryId: "default",
      });
      try {
        await command.ensureDefaultOntologyFile();
        await command.rebuildIndex();
        const owner = LOCAL_OWNER_AUTH_CONTEXT;
        const { archiveBuffer } = await service.exportBackup(owner);
        let relativePath: string;
        if (change === "first rejection") {
          store.upsertPendingConcept({
            pending_key: "噪音词",
            name: "噪音词",
            certification: "pending",
            evidence: [],
          });
          await command.rejectPendingConcept("噪音词");
          relativePath = "ontology/decisions.yaml";
        } else {
          const { concept } = await command.createConcept({
            name: "示例概念",
            aliases: [],
            summary: "备份后创建",
            key_points: [],
            tags: [],
            properties: {},
          });
          relativePath = concept.note_path;
        }

        const file = path.join(vault.realDir, relativePath);
        expect(fs.existsSync(file)).toBe(true);
        const check = await service.checkRestore(archiveBuffer, owner);
        expect(check.summary.files_to_remove).toBe(1);
        expect(fs.existsSync(file)).toBe(true);
        await service.runRestore(archiveBuffer, check.archive_sha256, owner);
        expect(fs.existsSync(file)).toBe(false);
      } finally {
        collab.close();
        store.close();
      }
    },
  );

  it.for(["file", "parent directory"])(
    "blocks a current %s link outside the library before comparing backup contents",
    async (kind, { skip }) => {
      const vault = createTempVault();
      const outside = createTempVault();
      const collab = CollabSqliteEngine.open(vault.realDir);
      const store = new SqliteFtsReadModelStore(vault.realDir);
      const command = new CommandService(
        vault.realDir,
        store,
        collab,
        new AuditChainManager(vault.realDir, collab.db),
      );
      const service = new BackupService({
        libraryRealDir: vault.realDir,
        command,
        collab,
        store,
        libraryId: "default",
      });
      try {
        await command.ensureDefaultOntologyFile();
        const folder = path.join(vault.realDir, "concepts", "nested");
        const file = path.join(folder, "example.md");
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(file, "example");
        const { archiveBuffer } = await service.exportBackup(LOCAL_OWNER_AUTH_CONTEXT);

        const link = kind === "file" ? file : folder;
        const target = path.join(outside.realDir, path.basename(link));
        fs.renameSync(link, target);
        try {
          fs.symlinkSync(target, link, kind === "file" ? "file" : "junction");
        } catch (error) {
          if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM") {
            skip("Windows requires permission to create file symlinks");
          }
          throw error;
        }
        await expect(
          service.checkRestore(archiveBuffer, LOCAL_OWNER_AUTH_CONTEXT),
        ).rejects.toMatchObject({
          status: 403,
          code: "PATH_FORBIDDEN",
        });
      } finally {
        collab.close();
        store.close();
      }
    },
  );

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
      libraryId: "default",
    });

    try {
      const bytes = buildSymlinkTarGz("evil-link", "../outside/secret.txt");
      await expect(
        backupService.checkRestore(bytes, LOCAL_OWNER_AUTH_CONTEXT),
      ).rejects.toMatchObject({ status: 422, code: "BACKUP_INVALID" });
    } finally {
      collab.close();
      store.close();
    }
  });
});
