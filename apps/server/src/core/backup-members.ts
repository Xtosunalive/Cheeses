import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { type BackupManifest, BackupManifestSchema, CheesesError } from "@cheeses/shared";
import * as tar from "tar";
import { validateArchiveEntrySafety } from "./validator-v2.js";

/**
 * 备份归档成员范围校验与安全解包（从 `core/backup-fs.ts` 拆出，保持白名单与路径校验完全一致）。
 */
export const MANIFEST_FILENAME = "backup-manifest.json";

export function computeFileSha256(filePath: string): string {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

export function collectUserEmptyDirs(
  rootDir: string,
  relBase: string,
  emptyDirsOut: string[],
): void {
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

export async function extractAndVerifyStaging(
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
