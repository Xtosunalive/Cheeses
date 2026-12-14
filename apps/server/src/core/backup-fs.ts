import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  type BackupManifest,
  type BackupManifestFile,
  BackupManifestSchema,
  type BackupRestoreCheckResponse,
  CheesesError,
} from "@cheeses/shared";
import Database from "better-sqlite3";
import * as tar from "tar";
import {
  COLLAB_SNAPSHOT_REL,
  PASSAGE_LINKS_BACKUP_REL,
  executeBackupRestoreWithStaging,
  recoverIncompleteRestoreIfNeeded,
} from "./backup-restore-fs.js";
import type { CollabSqliteEngine } from "./collab-sqlite-ops.js";
import { COLLAB_SCHEMA_VERSION } from "./collab-sqlite-schema.js";
import { chmod0600BestEffort, rmSyncWithRetry } from "./fs-retry.js";
import { validateArchiveEntrySafety } from "./validator-v2.js";

export { recoverIncompleteRestoreIfNeeded };

const MANIFEST_FILENAME = "backup-manifest.json";
const EXCLUDED_DIRS_ON_EXPORT = new Set([".git", ".obsidian", ".cheeses", "concepts", "ontology"]);

function computeFileSha256(filePath: string): string {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function collectFilesAndEmptyDirs(
  rootDir: string,
  relBase: string,
  filesOut: string[],
  emptyDirsOut: string[],
  ignoreNames: ReadonlySet<string>,
): void {
  const absDir = relBase ? path.join(rootDir, relBase) : rootDir;
  if (!fs.existsSync(absDir)) return;
  const entries = fs.readdirSync(absDir, { withFileTypes: true });
  const visibleEntries = entries.filter((e) => !ignoreNames.has(e.name));
  if (relBase && visibleEntries.length === 0) {
    emptyDirsOut.push(relBase);
    return;
  }
  for (const entry of visibleEntries) {
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      collectFilesAndEmptyDirs(rootDir, rel, filesOut, emptyDirsOut, new Set());
    } else if (entry.isFile()) {
      filesOut.push(rel);
    }
  }
}

export interface ExportBackupParams {
  readonly libraryRealDir: string;
  readonly collab: CollabSqliteEngine;
  readonly cheesesVersion: string;
  readonly managedSourceRelPaths: readonly string[];
}

export interface ExportBackupResult {
  readonly archivePath: string;
  readonly archiveSha256: string;
  readonly manifest: BackupManifest;
  readonly sizeBytes: number;
}

export async function exportBackupToTempArchive(
  params: ExportBackupParams,
): Promise<ExportBackupResult> {
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-backup-stage-"));
  const archivePath = path.join(os.tmpdir(), `cheeses-backup-${crypto.randomUUID()}.tar.gz`);

  try {
    const fileRelPaths: string[] = [];
    const emptyDirs: string[] = [];

    collectFilesAndEmptyDirs(params.libraryRealDir, "ontology", fileRelPaths, emptyDirs, new Set());
    collectFilesAndEmptyDirs(params.libraryRealDir, "concepts", fileRelPaths, emptyDirs, new Set());

    // 收集非系统/非产物目录中的空目录
    for (const entry of fs.readdirSync(params.libraryRealDir, { withFileTypes: true })) {
      if (
        !entry.isDirectory() ||
        EXCLUDED_DIRS_ON_EXPORT.has(entry.name) ||
        entry.name.startsWith(".")
      ) {
        continue;
      }
      collectUserEmptyDirs(params.libraryRealDir, entry.name, emptyDirs);
    }

    for (const rel of params.managedSourceRelPaths) {
      const src = path.join(params.libraryRealDir, rel);
      if (fs.existsSync(src) && fs.statSync(src).isFile()) {
        fileRelPaths.push(rel);
      }
    }

    const collabSnapDest = path.join(stageDir, COLLAB_SNAPSHOT_REL);
    params.collab.exportSanitizedSnapshot(collabSnapDest);
    fileRelPaths.push(COLLAB_SNAPSHOT_REL);
    if (fs.existsSync(path.join(params.libraryRealDir, PASSAGE_LINKS_BACKUP_REL))) {
      fileRelPaths.push(PASSAGE_LINKS_BACKUP_REL);
    }

    const manifestFiles: BackupManifestFile[] = [];
    for (const rel of [...new Set(fileRelPaths)].sort()) {
      const src =
        rel === COLLAB_SNAPSHOT_REL ? collabSnapDest : path.join(params.libraryRealDir, rel);
      const dest = path.join(stageDir, rel);
      if (src !== dest) {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(src, dest);
      }
      const stat = fs.statSync(dest);
      manifestFiles.push({
        relative_path: rel,
        sha256: computeFileSha256(dest),
        size: stat.size,
      });
    }

    const uniqueEmptyDirs = [...new Set(emptyDirs)].sort();
    for (const dirRel of uniqueEmptyDirs) {
      fs.mkdirSync(path.join(stageDir, dirRel), { recursive: true });
    }

    const manifest: BackupManifest = {
      manifest_version: "2.0",
      created_at: new Date().toISOString(),
      cheeses_version: params.cheesesVersion,
      collab_schema_version: COLLAB_SCHEMA_VERSION,
      files: manifestFiles,
      empty_dirs: uniqueEmptyDirs,
    };
    fs.writeFileSync(path.join(stageDir, MANIFEST_FILENAME), JSON.stringify(manifest, null, 2));

    const topEntries = fs.readdirSync(stageDir);
    await tar.create({ gzip: true, file: archivePath, cwd: stageDir, portable: true }, topEntries);
    chmod0600BestEffort(archivePath);
    const sizeBytes = fs.statSync(archivePath).size;
    const archiveSha256 = computeFileSha256(archivePath);
    return { archivePath, archiveSha256, manifest, sizeBytes };
  } finally {
    rmSyncWithRetry(stageDir, { recursive: true, force: true });
  }
}

/**
 * 读取临时归档字节并立即清理临时文件（守 Rule 2，避免敏感备份残留 os.tmpdir）。
 */
export function readAndCleanupTempArchive(archivePath: string): Buffer {
  try {
    return fs.readFileSync(archivePath);
  } finally {
    rmSyncWithRetry(archivePath, { force: true });
  }
}

/**
 * 把上传的备份归档落到私有临时文件（0600）并在消费完成后无条件清理：备份磁盘原语只在
 * `core/backup-fs` 落盘（守 Rule 2），且无论消费成功与否都不让敏感备份残留 os.tmpdir。
 */
export async function withTempUploadArchive<T>(
  bytes: Uint8Array,
  consume: (archivePath: string) => Promise<T>,
): Promise<T> {
  if (bytes.byteLength === 0) {
    throw new CheesesError(422, "BACKUP_INVALID", "上传的备份归档不能为空。");
  }
  const archivePath = path.join(os.tmpdir(), `cheeses-upload-${crypto.randomUUID()}.tar.gz`);
  await pipeline(
    Readable.from(Buffer.from(bytes)),
    fs.createWriteStream(archivePath, { mode: 0o600 }),
  );
  try {
    return await consume(archivePath);
  } finally {
    rmSyncWithRetry(archivePath, { force: true });
  }
}

function collectUserEmptyDirs(rootDir: string, relBase: string, emptyDirsOut: string[]): void {
  const absDir = path.join(rootDir, relBase);
  const entries = fs.readdirSync(absDir, { withFileTypes: true });
  if (entries.length === 0) {
    emptyDirsOut.push(relBase);
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.name.startsWith(".")) {
      collectUserEmptyDirs(rootDir, `${relBase}/${entry.name}`, emptyDirsOut);
    }
  }
}

async function extractAndVerifyStaging(
  archivePath: string,
  stageDir: string,
): Promise<BackupManifest> {
  const archiveEntries: { path: string; type: string }[] = [];
  await tar.list({
    file: archivePath,
    strict: true,
    onReadEntry: (entry) => {
      const safePath = validateArchiveEntrySafety(entry.path, entry.type);
      archiveEntries.push({ path: safePath, type: entry.type });
    },
  });

  if (archiveEntries.length === 0) {
    throw new CheesesError(422, "BACKUP_INVALID", "备份归档为空。");
  }

  fs.mkdirSync(stageDir, { recursive: true });
  await tar.extract({
    file: archivePath,
    cwd: stageDir,
    strict: true,
    preservePaths: false,
  });

  const manifestPath = path.join(stageDir, MANIFEST_FILENAME);
  if (!fs.existsSync(manifestPath)) {
    throw new CheesesError(422, "BACKUP_INVALID", "备份归档缺少 backup-manifest.json 清单。");
  }
  const parsed = BackupManifestSchema.safeParse(JSON.parse(fs.readFileSync(manifestPath, "utf8")));
  if (!parsed.success) {
    throw new CheesesError(422, "BACKUP_INVALID", "备份清单格式无效或版本不兼容。");
  }
  const manifest = parsed.data;

  for (const item of manifest.files) {
    validateArchiveEntrySafety(item.relative_path, "File");
    const target = path.join(stageDir, item.relative_path);
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
      throw new CheesesError(422, "BACKUP_INVALID", `备份缺少清单文件：${item.relative_path}`);
    }
    const stat = fs.statSync(target);
    if (stat.size !== item.size || computeFileSha256(target) !== item.sha256) {
      throw new CheesesError(422, "BACKUP_INVALID", `备份文件校验失败：${item.relative_path}`);
    }
  }

  for (const dirRel of manifest.empty_dirs) {
    validateArchiveEntrySafety(dirRel, "Directory");
    const targetDir = path.join(stageDir, dirRel);
    if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
      throw new CheesesError(422, "BACKUP_INVALID", `备份缺少空目录：${dirRel}`);
    }
  }

  return manifest;
}

export async function stageAndCheckBackupArchive(params: {
  readonly libraryRealDir: string;
  readonly collab: CollabSqliteEngine;
  readonly archivePath: string;
  readonly existingManagedRelPaths: readonly string[];
}): Promise<BackupRestoreCheckResponse> {
  const archiveSha256 = computeFileSha256(params.archivePath);
  const parentDir = path.dirname(params.libraryRealDir);
  const checkDir = path.join(parentDir, `.cheeses-check-${crypto.randomUUID()}`);

  try {
    const manifest = await extractAndVerifyStaging(params.archivePath, checkDir);
    const isTruthOrCollab = (p: string): boolean =>
      p.startsWith("ontology/") ||
      p.startsWith("concepts/") ||
      p === COLLAB_SNAPSHOT_REL ||
      p === PASSAGE_LINKS_BACKUP_REL;
    const currentTruthSet = new Set(params.existingManagedRelPaths.filter(isTruthOrCollab));
    const nextTruthFiles = manifest.files
      .map((f) => f.relative_path)
      .filter(
        (p) => isTruthOrCollab(p) && p !== COLLAB_SNAPSHOT_REL && p !== PASSAGE_LINKS_BACKUP_REL,
      );
    const nextTruthSet = new Set(nextTruthFiles);

    let filesToReplace = 0;
    let filesToAdd = 0;
    for (const p of nextTruthSet) {
      if (currentTruthSet.has(p)) filesToReplace += 1;
      else filesToAdd += 1;
    }
    let filesToRemove = 0;
    for (const p of currentTruthSet) {
      if (!nextTruthSet.has(p)) filesToRemove += 1;
    }

    let sourceDocsToRestore = 0;
    let sourceDocsSkippedExisting = 0;
    for (const f of manifest.files) {
      if (isTruthOrCollab(f.relative_path)) continue;
      if (fs.existsSync(path.join(params.libraryRealDir, f.relative_path))) {
        sourceDocsSkippedExisting += 1;
      } else {
        sourceDocsToRestore += 1;
      }
    }

    const { disabledAccounts, revokedTokens } = inspectSnapshotRevivals(
      path.join(checkDir, COLLAB_SNAPSHOT_REL),
      params.collab,
    );

    return {
      archive_sha256: archiveSha256,
      manifest,
      summary: {
        files_to_replace: filesToReplace,
        files_to_add: filesToAdd,
        files_to_remove: filesToRemove,
        empty_dirs_count: manifest.empty_dirs.length,
        source_docs_to_restore: sourceDocsToRestore,
        source_docs_skipped_existing: sourceDocsSkippedExisting,
      },
      will_revive_disabled_accounts: disabledAccounts,
      will_revive_revoked_tokens: revokedTokens,
    };
  } finally {
    rmSyncWithRetry(checkDir, { recursive: true, force: true });
  }
}

function inspectSnapshotRevivals(
  snapshotCollabPath: string,
  currentCollab: CollabSqliteEngine,
): { disabledAccounts: string[]; revokedTokens: string[] } {
  if (!fs.existsSync(snapshotCollabPath)) {
    return { disabledAccounts: [], revokedTokens: [] };
  }
  const currentDisabled = new Set(
    (
      currentCollab.db.prepare("SELECT username FROM accounts WHERE status = 'disabled'").all() as {
        username: string;
      }[]
    ).map((r) => r.username),
  );
  const currentRevoked = new Set(
    (
      currentCollab.db
        .prepare("SELECT name FROM mcp_tokens WHERE revoked_at IS NOT NULL")
        .all() as { name: string }[]
    ).map((r) => r.name),
  );

  const snapDb = new Database(snapshotCollabPath, { readonly: true });
  try {
    const snapActiveAccounts = (
      snapDb.prepare("SELECT username FROM accounts WHERE status = 'active'").all() as {
        username: string;
      }[]
    ).map((r) => r.username);
    const snapActiveTokens = (
      snapDb.prepare("SELECT name FROM mcp_tokens WHERE revoked_at IS NULL").all() as {
        name: string;
      }[]
    ).map((r) => r.name);
    return {
      disabledAccounts: snapActiveAccounts.filter((u) => currentDisabled.has(u)),
      revokedTokens: snapActiveTokens.filter((t) => currentRevoked.has(t)),
    };
  } finally {
    snapDb.close();
  }
}

export async function executeBackupRestore(params: {
  readonly libraryRealDir: string;
  readonly archivePath: string;
  readonly expectedArchiveSha256: string;
  readonly existingManagedRelPaths: readonly string[];
}): Promise<{ restoredFiles: number; restoredEmptyDirs: number }> {
  return executeBackupRestoreWithStaging({
    ...params,
    computeFileSha256,
    extractAndVerifyStaging,
  });
}
