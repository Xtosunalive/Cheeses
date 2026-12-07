import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  type AuthContext,
  type BackupRestoreCheckResponse,
  type BackupRestoreRunResponse,
  CheesesError,
  getActorRole,
  getActorUserId,
  isOwnerAuth,
} from "@cheeses/shared";
import { AuditChainManager } from "../../core/audit-chain.js";
import { executeBackupRestore, stageAndCheckBackupArchive } from "../../core/backup-fs.js";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import type { CommandService } from "../../core/command.js";
import type { ReadModelStore } from "../../core/read-model.js";

export interface BackupRestorerDeps {
  readonly libraryRealDir: string;
  readonly command: CommandService;
  readonly collab: CollabSqliteEngine;
  readonly store: ReadModelStore;
}

async function writeTempArchiveBytes(bytes: Uint8Array): Promise<string> {
  if (bytes.byteLength === 0) {
    throw new CheesesError(422, "BACKUP_INVALID", "上传的备份归档不能为空。");
  }
  const tmpPath = path.join(os.tmpdir(), `cheeses-upload-${crypto.randomUUID()}.tar.gz`);
  await pipeline(Readable.from(Buffer.from(bytes)), fs.createWriteStream(tmpPath, { mode: 0o600 }));
  return tmpPath;
}

function collectExistingManagedRelPaths(store: ReadModelStore): string[] {
  const rels = new Set<string>([
    "ontology/ontology.yaml",
    "ontology/sources.yaml",
    "ontology/relations.yaml",
  ]);
  for (const rec of store.conceptsById.values()) {
    rels.add(`concepts/${rec.concept.id}.md`);
  }
  for (const item of store.listDocuments()) {
    if (!item.document.excluded_by_blacklist) {
      rels.add(item.document.relative_path);
    }
  }
  return [...rels];
}

export async function checkBackupArchive(
  deps: BackupRestorerDeps,
  archiveBytes: Uint8Array,
  auth: AuthContext,
): Promise<BackupRestoreCheckResponse> {
  if (!isOwnerAuth(auth)) {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "仅系统所有者（Owner）可执行恢复预检。");
  }
  const archivePath = await writeTempArchiveBytes(archiveBytes);
  return stageAndCheckBackupArchive({
    libraryRealDir: deps.libraryRealDir,
    collab: deps.collab,
    archivePath,
    existingManagedRelPaths: collectExistingManagedRelPaths(deps.store),
  });
}

export async function runBackupRestore(
  deps: BackupRestorerDeps,
  archiveBytes: Uint8Array,
  expectedArchiveSha256: string,
  auth: AuthContext,
): Promise<BackupRestoreRunResponse> {
  if (!isOwnerAuth(auth)) {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "仅系统所有者（Owner）可执行整包恢复。");
  }
  const actualSha = crypto.createHash("sha256").update(archiveBytes).digest("hex");
  if (actualSha !== expectedArchiveSha256) {
    throw new CheesesError(
      409,
      "BACKUP_HASH_MISMATCH",
      "恢复确认的归档校验指纹与预检结果不一致，请重新预检后再执行恢复。",
    );
  }

  const archivePath = await writeTempArchiveBytes(archiveBytes);
  const existingManagedRelPaths = collectExistingManagedRelPaths(deps.store);

  const restored = await deps.command.runExclusive(async (ctx) => {
    const result = await executeBackupRestore({
      libraryRealDir: deps.libraryRealDir,
      archivePath,
      expectedArchiveSha256,
      existingManagedRelPaths,
    });
    await deps.store.rebuildFromDisk({
      cleanDanglingRelations: (danglingIds) => ctx.cleanDanglingRelations(danglingIds),
    });
    return result;
  }, auth);

  // collab.sqlite 已被恢复替换，重新打开活动连接并追加恢复衔接审计项与外部锚点
  deps.collab.reopen();
  const audit = new AuditChainManager(deps.libraryRealDir, deps.collab);
  const head = audit.appendAndFlush({
    actorUserId: getActorUserId(auth),
    actorRole: getActorRole(auth),
    actionId: "backup.restore",
    riskTier: "L3",
    targetRef: expectedArchiveSha256,
    outcome: "ok",
    detailSummary: `restored_files=${restored.restoredFiles}, restored_empty_dirs=${restored.restoredEmptyDirs}`,
  });
  deps.collab.recordSystemChangeCursor({
    family: "backup",
    entityId: "restore",
    updatedAt: new Date().toISOString(),
  });
  const auditSeq = head.seq;

  return {
    restored: true,
    archive_sha256: expectedArchiveSha256,
    restored_files: restored.restoredFiles,
    restored_empty_dirs: restored.restoredEmptyDirs,
    audit_seq: auditSeq,
  };
}
