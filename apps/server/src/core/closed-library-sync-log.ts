import fs from "node:fs";
import path from "node:path";
import type { SyncLogEntry } from "@cheeses/shared";
import Database from "better-sqlite3";
import { type BetterSQLite3Database, drizzle } from "drizzle-orm/better-sqlite3";
import { appendSyncLogOp } from "./sqlite-ai-ops.js";

/**
 * 已关闭运行态的延迟 sync_logs 极小写入（ADR-119：晚到写入拒绝并记日志）：
 * - 对**原库现有** `.cheeses/index.sqlite` 以 `fileMustExist` 打开——库文件不存在即失败
 *   返回 false，绝不创建文件、绝不写另一库、绝不重开采集运行态；
 * - 复用 `appendSyncLogOp`（同一插入 + 200 条保留修剪口径），用完即关，不持句柄；
 * - 打开/写入失败静默返回 false（日志通道不可用时不反噬主流程）。
 */
export function appendSyncLogToClosedLibrary(
  libraryRealDir: string,
  entry: Omit<SyncLogEntry, "id">,
): boolean {
  const dbPath = path.join(libraryRealDir, ".cheeses", "index.sqlite");
  if (!fs.existsSync(dbPath)) {
    return false;
  }
  let db: Database.Database | undefined;
  try {
    db = new Database(dbPath, { fileMustExist: true });
    const ddb: BetterSQLite3Database = drizzle(db);
    db.transaction(() => appendSyncLogOp(db!, ddb, entry))();
    return true;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}
