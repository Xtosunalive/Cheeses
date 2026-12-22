import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { type BackupManifest, CheesesError } from "@cheeses/shared";
import writeFileAtomic from "write-file-atomic";
import { renameSyncWithRetry, rmSyncWithRetry } from "./fs-retry.js";

export const COLLAB_SNAPSHOT_REL = ".cheeses/collab.sqlite";

interface RestoreStateMarker {
  readonly state: "swapping";
  readonly libraryRealDir: string;
  readonly backupDir: string;
  readonly stageDir: string;
  readonly movedOldRelPaths: string[];
  readonly installedRelPaths: string[];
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
  const statePath = path.join(parentDir, ".cheeses-restore-state.json");

  const manifest = await params.extractAndVerifyStaging(params.archivePath, stageDir);
  const isTruthOrCollab = (p: string): boolean =>
    p === "ontology" ||
    p.startsWith("ontology/") ||
    p === "concepts" ||
    p.startsWith("concepts/") ||
    p === COLLAB_SNAPSHOT_REL;

  // VAL-12：仅回滚替换 ontology/、concepts/、.cheeses/collab.sqlite。
  const uniqueOldRel = ["ontology", "concepts", COLLAB_SNAPSHOT_REL];
  const marker: RestoreStateMarker = {
    state: "swapping",
    libraryRealDir: params.libraryRealDir,
    backupDir,
    stageDir,
    movedOldRelPaths: [],
    installedRelPaths: [],
  };

  fs.mkdirSync(backupDir, { recursive: true });
  writeFileAtomic.sync(statePath, JSON.stringify(marker));

  let restoredFiles = 0;
  try {
    for (const rel of uniqueOldRel) {
      const src = path.join(params.libraryRealDir, rel);
      if (fs.existsSync(src)) {
        const dest = path.join(backupDir, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        renameSyncWithRetry(src, dest);
        marker.movedOldRelPaths.push(rel);
      }
    }
    // 清理旧 collab.sqlite 遗留的 WAL/SHM 边车文件，防止新库重放旧事务日志
    for (const suffix of ["-wal", "-shm"]) {
      rmSyncWithRetry(path.join(params.libraryRealDir, `${COLLAB_SNAPSHOT_REL}${suffix}`), {
        force: true,
      });
    }
    writeFileAtomic.sync(statePath, JSON.stringify(marker));

    for (const item of manifest.files) {
      const src = path.join(stageDir, item.relative_path);
      const dest = path.join(params.libraryRealDir, item.relative_path);
      if (!isTruthOrCollab(item.relative_path) && fs.existsSync(dest)) {
        continue;
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      renameSyncWithRetry(src, dest);
      marker.installedRelPaths.push(item.relative_path);
      restoredFiles += 1;
    }
    for (const dirRel of manifest.empty_dirs) {
      fs.mkdirSync(path.join(params.libraryRealDir, dirRel), { recursive: true });
    }
    writeFileAtomic.sync(statePath, JSON.stringify(marker));

    rmSyncWithRetry(backupDir, { recursive: true, force: true });
    rmSyncWithRetry(stageDir, { recursive: true, force: true });
    rmSyncWithRetry(statePath, { force: true });
    return {
      restoredFiles,
      restoredEmptyDirs: manifest.empty_dirs.length,
      restoredCollabSchemaVersion: manifest.collab_schema_version,
    };
  } catch (err) {
    rollbackFromMarker(marker);
    rmSyncWithRetry(stageDir, { recursive: true, force: true });
    rmSyncWithRetry(statePath, { force: true });
    throw err;
  }
}

function rollbackFromMarker(marker: RestoreStateMarker): void {
  for (const rel of marker.installedRelPaths) {
    rmSyncWithRetry(path.join(marker.libraryRealDir, rel), { recursive: true, force: true });
  }
  for (const rel of marker.movedOldRelPaths) {
    const bak = path.join(marker.backupDir, rel);
    const dest = path.join(marker.libraryRealDir, rel);
    if (fs.existsSync(bak)) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      renameSyncWithRetry(bak, dest);
    }
  }
  rmSyncWithRetry(marker.backupDir, { recursive: true, force: true });
}

export function recoverIncompleteRestoreIfNeeded(libraryRealDir: string): boolean {
  const parentDir = path.dirname(libraryRealDir);
  const statePath = path.join(parentDir, ".cheeses-restore-state.json");
  if (!fs.existsSync(statePath)) {
    return false;
  }
  try {
    const marker = JSON.parse(fs.readFileSync(statePath, "utf8")) as RestoreStateMarker;
    if (marker.libraryRealDir === libraryRealDir) {
      rollbackFromMarker(marker);
    }
  } finally {
    rmSyncWithRetry(statePath, { force: true });
  }
  return true;
}
