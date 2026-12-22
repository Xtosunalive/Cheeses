import crypto from "node:crypto";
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
import {
  executeBackupRestore,
  stageAndCheckBackupArchive,
  withTempUploadArchive,
} from "../../core/backup-fs.js";
import { createEvidenceWriter } from "../../core/collab-evidence-ops.js";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import type { CommandService } from "../../core/command.js";
import type { ReadModelStore } from "../../core/read-model.js";

export interface BackupRestorerDeps {
  readonly libraryRealDir: string;
  readonly command: CommandService;
  readonly collab: CollabSqliteEngine;
  readonly store: ReadModelStore;
  /** 绑定目标库 ID（ADR-119）：恢复后历史起点按该库写入，不读全局活动库。 */
  readonly libraryId: string;
  readonly onAfterRestore?: () => void;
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

/** 历史证据八表自 collab.sqlite 2.3.0 起（ADR-118）：更早版本（2.2.x）恢复才记历史起点。 */
function isPreEvidenceCollabSchema(version: string): boolean {
  const tuple = (value: string): number[] =>
    value
      .split(".")
      .map((part) => Number.parseInt(part, 10))
      .map((n) => (Number.isFinite(n) ? n : 0));
  const [a = 0, b = 0, c = 0] = tuple(version);
  const [x = 2, y = 3, z = 0] = tuple("2.3.0");
  return a * 10000 + b * 100 + c < x * 10000 + y * 100 + z;
}

export async function checkBackupArchive(
  deps: BackupRestorerDeps,
  archiveBytes: Uint8Array,
  auth: AuthContext,
): Promise<BackupRestoreCheckResponse> {
  if (!isOwnerAuth(auth)) {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "仅系统所有者（Owner）可执行恢复预检。");
  }
  return withTempUploadArchive(archiveBytes, (archivePath) =>
    stageAndCheckBackupArchive({
      libraryRealDir: deps.libraryRealDir,
      collab: deps.collab,
      archivePath,
      existingManagedRelPaths: collectExistingManagedRelPaths(deps.store),
    }),
  );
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

  const existingManagedRelPaths = collectExistingManagedRelPaths(deps.store);
  const restored = await withTempUploadArchive(archiveBytes, (archivePath) =>
    deps.command.runExclusive(async (ctx) => {
      // Windows 下 better-sqlite3 打开期间禁止覆盖/删除库文件及 WAL 边车，先显式关闭再恢复并在 finally 重开
      deps.collab.close();
      let result: {
        restoredFiles: number;
        restoredEmptyDirs: number;
        restoredCollabSchemaVersion: string;
      };
      try {
        result = await executeBackupRestore({
          libraryRealDir: deps.libraryRealDir,
          archivePath,
          expectedArchiveSha256,
          existingManagedRelPaths,
        });
      } finally {
        deps.collab.reopen();
      }
      await deps.store.rebuildFromDisk({
        cleanDanglingRelations: (danglingIds) => ctx.cleanDanglingRelations(danglingIds),
      });
      // 历史起点按已验证清单的 collab_schema_version 判定——仅证据八表出现前
      // （< 2.3.0，即 2.2.x 旧包）的恢复才记一行起点，实扫再记；恢复 2.3.0 新包（含实际
      // 空库）零插入，序号随快照连续，不补造过去（ADR-118）。
      if (isPreEvidenceCollabSchema(result.restoredCollabSchemaVersion)) {
        createEvidenceWriter({
          collab: deps.collab,
          libraryId: deps.libraryId,
        }).recordHistoryStartIfEmpty("restore", new Date().toISOString());
      }
      deps.onAfterRestore?.();
      return result;
    }, auth),
  );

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
