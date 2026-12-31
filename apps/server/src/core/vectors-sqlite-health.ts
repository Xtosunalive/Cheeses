import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { renameSyncWithRetry } from "./fs-retry.js";
import { logger } from "./logger.js";
import { VECTORS_DDL_STATEMENTS, VECTORS_SCHEMA_VERSION } from "./vectors-sqlite-schema.js";

function openChecked(file: string, readonly: boolean): Database.Database {
  const db = new Database(file, { readonly, fileMustExist: readonly });
  try {
    db.pragma("busy_timeout = 5000");
    if (db.pragma("quick_check(1)", { simple: true }) !== "ok") {
      throw new Database.SqliteError("Vector cache failed quick_check", "SQLITE_CORRUPT");
    }
    if (readonly) return db;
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

export function openVectorsDatabase(file: string, readonly: false): Database.Database;
export function openVectorsDatabase(file: string, readonly: true): Database.Database | null;
export function openVectorsDatabase(file: string, readonly: boolean): Database.Database | null {
  if (!readonly) fs.mkdirSync(path.dirname(file), { recursive: true });
  const original = fs.lstatSync(file, { throwIfNoEntry: false });
  if (readonly && !original) return null;
  try {
    return openChecked(file, readonly);
  } catch (error) {
    // 锁冲突、权限、磁盘空间和 SQL 错误不能触发文件替换。
    if (
      !(error instanceof Database.SqliteError) ||
      !(
        error.code === "SQLITE_NOTADB" ||
        error.code === "SQLITE_CORRUPT" ||
        error.code.startsWith("SQLITE_CORRUPT_")
      )
    )
      throw error;
    if (readonly) return null;
    const current = fs.lstatSync(file);
    if (original?.isFile() && current.dev === original.dev && current.ino === original.ino) {
      quarantine(file);
    }
    return openChecked(file, false);
  }
}
