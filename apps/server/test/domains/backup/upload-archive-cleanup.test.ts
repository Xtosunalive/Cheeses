import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { LOCAL_OWNER_AUTH_CONTEXT } from "@cheeses/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { AuditChainManager } from "../../../src/core/audit-chain.js";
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
  header.write("2", 156, 1, "ascii");
  header.write(linkTarget, 157, Math.min(linkTarget.length, 100), "utf8");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let checksum = 0;
  for (let i = 0; i < 512; i += 1) checksum += header[i] ?? 0;
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return zlib.gzipSync(Buffer.concat([header, Buffer.alloc(1024, 0)]));
}

/**
 * 上传归档零残留（安全）：恢复预检 / 恢复执行会把上传的整包备份落到 `os.tmpdir()` 私有临时文件
 * （归档含整库内容与账号口令哈希），成功、预检失败、恢复失败三条路径都必须用完即删。
 */
describe("BackupService upload archive cleanup (no sensitive residue in os.tmpdir)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("deletes the uploaded archive after restore check, failed restore and successful restore", async () => {
    const vault = createTempVault();
    const realTmp = os.tmpdir();
    const privateTmp = fs.mkdtempSync(path.join(realTmp, "cheeses-upload-cleanup-"));
    // 本进程内的 os.tmpdir() 改指私有目录（Windows 优先读 TEMP/TMP，POSIX 读 TMPDIR），残留断言才不受并行用例干扰。
    vi.stubEnv("TMPDIR", privateTmp);
    vi.stubEnv("TEMP", privateTmp);
    vi.stubEnv("TMP", privateTmp);
    expect(os.tmpdir()).toBe(privateTmp);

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
    const leftovers = (): string[] => fs.readdirSync(privateTmp).sort();

    try {
      const exported = await backupService.exportBackup(LOCAL_OWNER_AUTH_CONTEXT);

      // 1) 恢复预检成功
      const check = await backupService.checkRestore(
        exported.archiveBuffer,
        LOCAL_OWNER_AUTH_CONTEXT,
      );
      expect(check.archive_sha256).toBe(exported.response.archive_sha256);
      expect(leftovers(), "恢复预检后不得残留上传归档").toEqual([]);

      // 2) 恶意归档：预检失败（解包安全校验 422）
      const evilBytes = buildSymlinkTarGz("evil-link", "../outside/secret.txt");
      await expect(
        backupService.checkRestore(evilBytes, LOCAL_OWNER_AUTH_CONTEXT),
      ).rejects.toMatchObject({ status: 422, code: "BACKUP_INVALID" });
      expect(leftovers(), "预检失败后不得残留上传归档").toEqual([]);

      // 3) 恶意归档：恢复执行失败（已进 Command 串行队列后回滚）
      const evilSha = crypto.createHash("sha256").update(evilBytes).digest("hex");
      await expect(
        backupService.runRestore(evilBytes, evilSha, LOCAL_OWNER_AUTH_CONTEXT),
      ).rejects.toMatchObject({ code: "BACKUP_INVALID" });
      expect(leftovers(), "恢复失败后不得残留上传归档").toEqual([]);

      // 4) 恢复执行成功
      const run = await backupService.runRestore(
        exported.archiveBuffer,
        check.archive_sha256,
        LOCAL_OWNER_AUTH_CONTEXT,
      );
      expect(run.restored).toBe(true);
      expect(leftovers(), "恢复成功后不得残留上传归档").toEqual([]);
    } finally {
      collab.close();
      store.close();
      vi.unstubAllEnvs();
      fs.rmSync(privateTmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
});
