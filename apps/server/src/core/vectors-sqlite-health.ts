import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { renameSyncWithRetry, rmSyncWithRetry } from "./fs-retry.js";
import { logger } from "./logger.js";
import { VECTORS_DDL_STATEMENTS, VECTORS_SCHEMA_VERSION } from "./vectors-sqlite-schema.js";

function openWritable(file: string): Database.Database {
  const db = new Database(file);
  try {
    db.pragma("busy_timeout = 5000");
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = NORMAL");
    db.transaction(() => {
      for (const ddl of VECTORS_DDL_STATEMENTS) db.exec(ddl);
      db.pragma(`user_version = ${VECTORS_SCHEMA_VERSION}`);
    })();
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** 主文件最后移动，确保恢复中断时不会把旧日志应用到新库。 */
function quarantine(file: string): void {
  const dir = fs.mkdtempSync(`${file}.corrupt-`);
  const moved: string[] = [];
  try {
    for (const suffix of ["-wal", "-shm", "-journal", ""]) {
      const src = file + suffix;
      const stat = fs.lstatSync(src, { throwIfNoEntry: false });
      if (!stat && suffix) continue;
      if (!stat?.isFile()) throw new Error("向量库隔离失败，文件缺失或类型异常");
      renameSyncWithRetry(src, path.join(dir, path.basename(src)));
      moved.push(src);
    }
  } catch (error) {
    for (const src of moved.reverse()) renameSyncWithRetry(path.join(dir, path.basename(src)), src);
    fs.rmdirSync(dir);
    throw error;
  }
  logger.warn({ backup: path.basename(dir) }, "向量与摘要缓存损坏，已隔离并准备重建");
}

// SHM 是 SQLite 从 WAL 重建的共享内存索引，不能拿它充当快照的一部分。
const snapshotSuffixes = ["", "-wal", "-journal"];

function sourceStamp(file: string): string {
  return snapshotSuffixes
    .map((suffix) => {
      const stat = fs.lstatSync(file + suffix, { bigint: true, throwIfNoEntry: false });
      if (!stat) return "-";
      if (!stat.isFile()) throw new Error("向量库文件类型异常");
      return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
    })
    .join("|");
}

function isCorrupt(error: unknown): boolean {
  return (
    error instanceof Database.SqliteError &&
    (error.code === "SQLITE_NOTADB" ||
      error.code === "SQLITE_CORRUPT" ||
      error.code.startsWith("SQLITE_CORRUPT_"))
  );
}

/** SQLite 即便只读打开也可能创建 SHM；只让副本执行恢复和完整性检查。 */
function inspectCopy(file: string, readonly: boolean): Database.Database | null {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-vectors-"));
  const copy = path.join(dir, "vectors.sqlite");
  try {
    for (const suffix of snapshotSuffixes) {
      if (suffix && !fs.existsSync(file + suffix)) continue;
      fs.copyFileSync(file + suffix, copy + suffix, fs.constants.COPYFILE_FICLONE);
      fs.chmodSync(copy + suffix, 0o600);
    }
    const probe = new Database(copy, { fileMustExist: true });
    try {
      if (probe.pragma("quick_check(1)", { simple: true }) !== "ok") {
        throw new Database.SqliteError("Vector cache failed quick_check", "SQLITE_CORRUPT");
      }
      if (!readonly) return null;
      // 只读服务随主库或 WAL 变化刷新。合并副本中的 WAL 后再交给只读内存连接。
      probe.pragma("journal_mode = DELETE");
      return new Database(probe.serialize(), { readonly: true });
    } finally {
      probe.close();
    }
  } finally {
    rmSyncWithRetry(dir, { recursive: true, force: true });
  }
}

export function openVectorsDatabase(file: string, readonly: false): Database.Database;
export function openVectorsDatabase(file: string, readonly: true): Database.Database | null;
export function openVectorsDatabase(file: string, readonly: boolean): Database.Database | null {
  if (!readonly) fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return readonly ? null : openWritable(file);
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = sourceStamp(file);
    let reader: Database.Database | null = null;
    let corrupt = false;
    try {
      reader = inspectCopy(file, readonly);
    } catch (error) {
      // 权限、空间、锁冲突等错误不能触发隔离。
      if (!isCorrupt(error)) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT" && before !== sourceStamp(file))
          continue;
        throw error;
      }
      corrupt = true;
    }
    if (before !== sourceStamp(file)) {
      reader?.close();
      continue;
    }
    if (readonly) return reader;
    if (corrupt) quarantine(file);
    return openWritable(file);
  }
  // 活跃写入导致副本不稳定时禁止依据副本替换原库。
  if (readonly) return null;
  throw new Database.SqliteError("向量库正在变化，请稍后重试", "SQLITE_BUSY");
}
