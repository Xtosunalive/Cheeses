import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { type BackupManifest, CheesesError } from "@cheeses/shared";
import writeFileAtomic from "write-file-atomic";
import { renameSyncWithRetry, rmSyncWithRetry } from "./fs-retry.js";

export const COLLAB_SNAPSHOT_REL = ".cheeses/collab.sqlite";

/** 恢复交换标记文件名（库父目录级；持久协议，不改名不改字段）。 */
export const RESTORE_STATE_FILENAME = ".cheeses-restore-state.json";

function restoreStatePath(libraryRealDir: string): string {
  return path.join(path.dirname(libraryRealDir), RESTORE_STATE_FILENAME);
}

interface RestoreStateMarker {
  /**
   * swapping=回滚窗口；committed=提交点已过（此后任何清理失败都不是回滚信号）。
   * 旧版本标记恒为 swapping，恢复按「备份目录是否仍在」单独判定（见 rollbackFromMarker）。
   */
  readonly state: "swapping" | "committed";
  readonly libraryRealDir: string;
  readonly backupDir: string;
  readonly stageDir: string;
  movedOldRelPaths: string[];
  installedRelPaths: string[];
}

export async function executeBackupRestoreWithStaging(params: {
  readonly libraryRealDir: string;
  readonly archivePath: string;
  readonly expectedArchiveSha256: string;
  readonly existingManagedRelPaths: readonly string[];
  readonly computeFileSha256: (filePath: string) => string;
  readonly extractAndVerifyStaging: (
    archivePath: string,
    stageDir: string,
  ) => Promise<BackupManifest>;
  /**
   * 全部文件安装完成后、清理备份与交换标记**之前**的落盘收尾（v3.7 fix3b：恢复前排除
   * 限制的更严范围合并必须在这个窗口内持久化）。抛错即走既有整体回滚——旧 ontology/
   * concepts/collab 原样移回，恢复失败，绝不出现「新内容已替换、限制未落盘」的中间态。
   * 进入本窗口前完整回滚清单已持久化：进程在本窗口内死亡，重启仍按同一清单幂等回滚。
   */
  readonly finalizeInstalled?: () => Promise<void> | void;
}): Promise<{
  restoredFiles: number;
  restoredEmptyDirs: number;
  /** 已验证清单声明的协作库 schema 版本（历史起点按它判定，不按表空否猜测）。 */
  restoredCollabSchemaVersion: string;
}> {
  const actualSha = params.computeFileSha256(params.archivePath);
  if (actualSha !== params.expectedArchiveSha256) {
    throw new CheesesError(
      409,
      "BACKUP_HASH_MISMATCH",
      "恢复确认的归档校验指纹与预检结果不一致，请重新预检后再执行恢复。",
    );
  }

  const parentDir = path.dirname(params.libraryRealDir);
  const id = crypto.randomUUID();
  const stageDir = path.join(parentDir, `.cheeses-restore-${id}`);
  const backupDir = path.join(parentDir, `.cheeses-restore-bak-${id}`);
  const statePath = restoreStatePath(params.libraryRealDir);

  const manifest = await params.extractAndVerifyStaging(params.archivePath, stageDir);
  const isTruthOrCollab = (p: string): boolean =>
    p === "ontology" ||
    p.startsWith("ontology/") ||
    p === "concepts" ||
    p.startsWith("concepts/") ||
    p === COLLAB_SNAPSHOT_REL;

  // VAL-12：仅回滚替换 ontology/、concepts/、.cheeses/collab.sqlite。
  const uniqueOldRel = ["ontology", "concepts", COLLAB_SNAPSHOT_REL];
  // 将换入的真身/协作库路径在物理交换前先入清单（真身必然整组替换；非真身新文件
  // 由下方安装循环即时补登）。
  const installTruthRels = manifest.files
    .map((item) => item.relative_path)
    .filter((rel) => isTruthOrCollab(rel));
  const marker: RestoreStateMarker = {
    state: "swapping",
    libraryRealDir: params.libraryRealDir,
    backupDir,
    stageDir,
    movedOldRelPaths: uniqueOldRel.filter((rel) =>
      fs.existsSync(path.join(params.libraryRealDir, rel)),
    ),
    installedRelPaths: installTruthRels,
  };

  fs.mkdirSync(backupDir, { recursive: true });
  // v3.7 A（恢复中断窗口）：**完整回滚意图先于任何物理交换落盘**。进程在任一步
  // （移动旧真身、换入、finalizeInstalled 合并落盘）死亡后，盘上标记都持有全部
  // 待移出/待换入路径，重启回滚按它幂等执行——不再依赖「每步之后重写清单」，
  // 杜绝「旧清单过期 → 首次重启 ENOTEMPTY → 标记被误删 → 第二次重启带着
  // 排除前材料直接开库」的连锁。
  writeFileAtomic.sync(statePath, JSON.stringify(marker));

  let restoredFiles = 0;
  let committed = false;
  try {
    for (const rel of uniqueOldRel) {
      const src = path.join(params.libraryRealDir, rel);
      if (fs.existsSync(src)) {
        const dest = path.join(backupDir, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        renameSyncWithRetry(src, dest);
      }
    }
    // 清理旧 collab.sqlite 遗留的 WAL/SHM 边车文件，防止新库重放旧事务日志
    for (const suffix of ["-wal", "-shm"]) {
      rmSyncWithRetry(path.join(params.libraryRealDir, `${COLLAB_SNAPSHOT_REL}${suffix}`), {
        force: true,
      });
    }

    for (const item of manifest.files) {
      const src = path.join(stageDir, item.relative_path);
      const dest = path.join(params.libraryRealDir, item.relative_path);
      if (!isTruthOrCollab(item.relative_path) && fs.existsSync(dest)) {
        continue;
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      renameSyncWithRetry(src, dest);
      if (!marker.installedRelPaths.includes(item.relative_path)) {
        // 非真身新文件（目标原先不存在）按安装进度即时登记持久化。
        marker.installedRelPaths.push(item.relative_path);
        writeFileAtomic.sync(statePath, JSON.stringify(marker));
      }
      restoredFiles += 1;
    }
    for (const dirRel of manifest.empty_dirs) {
      fs.mkdirSync(path.join(params.libraryRealDir, dirRel), { recursive: true });
    }
    if (params.finalizeInstalled) {
      await params.finalizeInstalled();
    }
    // 提交点：全部材料与更严范围策略已完整落盘，先原子改写标记为 committed，再进入
    // 不可逆清理。此后任何清理失败都不是回滚信号——库内已是恢复结果，committed 标记
    // 留待下次启动清除残留；也绝不会再按 swapping 把已提交内容当「换入物」误删。
    writeFileAtomic.sync(statePath, JSON.stringify({ ...marker, state: "committed" }));
    committed = true;

    rmSyncWithRetry(backupDir, { recursive: true, force: true });
    rmSyncWithRetry(stageDir, { recursive: true, force: true });
    rmSyncWithRetry(statePath, { force: true });
    return {
      restoredFiles,
      restoredEmptyDirs: manifest.empty_dirs.length,
      restoredCollabSchemaVersion: manifest.collab_schema_version,
    };
  } catch (err) {
    if (committed) {
      // 提交点已过：清理失败绝不回滚已提交的恢复。stageDir 不参与终态，尽力清理；
      // committed 标记原样保留，下次启动 recoverIncompleteRestoreIfNeeded 清除。
      rmSyncWithRetry(stageDir, { recursive: true, force: true });
      throw err;
    }
    try {
      rollbackFromMarker(marker);
    } catch (rollbackErr) {
      // 回滚未完成（瞬时失败/部分完成）：保留交换标记与备份目录，由下一次启动
      // recoverIncompleteRestoreIfNeeded 重试（幂等）；stageDir 内容已不参与回滚，
      // 可清理。向上抛回滚错误以阻断本次恢复结果被误用。
      rmSyncWithRetry(stageDir, { recursive: true, force: true });
      throw rollbackErr;
    }
    rmSyncWithRetry(stageDir, { recursive: true, force: true });
    rmSyncWithRetry(statePath, { force: true });
    throw err;
  }
}

function isUnderManagedRoot(rel: string, root: string): boolean {
  return rel === root || rel.startsWith(`${root}/`);
}

function removeCollabSidecars(libraryRealDir: string): void {
  // 换入的协作库快照同样清掉 WAL/SHM 边车，防旧事务日志重放。
  for (const suffix of ["-wal", "-shm"]) {
    rmSyncWithRetry(path.join(libraryRealDir, `${COLLAB_SNAPSHOT_REL}${suffix}`), {
      force: true,
    });
  }
}

/**
 * 按盘上标记回滚（幂等、可重入、内容安全）。核心不变量：预登记的 installedRelPaths
 * 只是**意图**，不等于已安装——对每类受管根（ontology/concepts/collab）只有**对应
 * 备份仍在**才允许清理换入根并回移该根；备份已不在的根视为已归位或已提交，绝不删除
 * 尚未移出或已回移的唯一原件。
 * - 备份目录整体已不在（旧格式标记：成功提交清理后未删标记，或回滚整体完成后未删
 *   标记）：两种可能下库内都是完整终态，零改动是唯一内容安全的判定。
 * - 整根先 rm 后回移：嵌套新生成文件、暂存残留一并清除，重命名永不 ENOTEMPTY；
 *   清理/回移失败即中断重试（对应备份仍在，下次重启继续），绝不触碰其他资料或其他库。
 */
function rollbackFromMarker(marker: RestoreStateMarker): void {
  if (marker.state === "committed") return;
  if (!fs.existsSync(marker.backupDir)) return;
  for (const root of marker.movedOldRelPaths) {
    const bak = path.join(marker.backupDir, root);
    if (!fs.existsSync(bak)) continue;
    const dest = path.join(marker.libraryRealDir, root);
    rmSyncWithRetry(dest, { recursive: true, force: true });
    if (root === COLLAB_SNAPSHOT_REL) removeCollabSidecars(marker.libraryRealDir);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    renameSyncWithRetry(bak, dest);
  }
  for (const rel of marker.installedRelPaths) {
    // 移出根内的条目由根级交换处理：备份在 → 随整根清除回移；备份不在 → 该根已归位，
    // 根内是唯一原件，绝不按换入意图误删。仅根外的换入物（原不存在才安装）按意图移除。
    if (marker.movedOldRelPaths.some((root) => isUnderManagedRoot(rel, root))) continue;
    rmSyncWithRetry(path.join(marker.libraryRealDir, rel), { recursive: true, force: true });
    if (rel === COLLAB_SNAPSHOT_REL) removeCollabSidecars(marker.libraryRealDir);
  }
  rmSyncWithRetry(marker.backupDir, { recursive: true, force: true });
}

export function recoverIncompleteRestoreIfNeeded(libraryRealDir: string): boolean {
  const statePath = restoreStatePath(libraryRealDir);
  if (!fs.existsSync(statePath)) {
    return false;
  }
  // 清单缺失/损坏时 JSON.parse 抛错向上传播：启动被阻断、标记原样保留，
  // 绝不带着不可判定的半换入状态直接开库。
  const marker = JSON.parse(fs.readFileSync(statePath, "utf8")) as RestoreStateMarker;
  if (marker.libraryRealDir !== libraryRealDir) {
    // 其他库的交换标记不属于本库启动：原样保留（删除会让真正所属库下次启动
    // 丢失可恢复信息、带着半换入内容直接开库）。
    return true;
  }
  // committed：恢复已提交，回滚零接触；swapping 且备份目录已不在（旧格式二义态）：
  // 库内必是完整终态（已提交或已整体回移），同样零接触。两者都只清标记与残留目录。
  // swapping 且备份仍在：按标记重入回滚——备份仍在的根换回、已回移的根按「备份不在
  // 即已归位」保住唯一原件；回滚失败异常向上抛（启动阻断），标记保留供下一次启动重试。
  rollbackFromMarker(marker);
  rmSyncWithRetry(marker.backupDir, { recursive: true, force: true });
  rmSyncWithRetry(marker.stageDir, { recursive: true, force: true });
  rmSyncWithRetry(statePath, { force: true });
  return true;
}
