import crypto from "node:crypto";
import {
  type AuthContext,
  type BackupRestoreCheckResponse,
  type BackupRestoreRunResponse,
  CheesesError,
  type IgnorePathEntry,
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
import { createPassageEventDateResolver } from "../../core/collab-evidence-event-ops.js";
import { createEvidenceWriter } from "../../core/collab-evidence-ops.js";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import type { CommandService } from "../../core/command.js";
import { isBlacklistedRelPath, stripIgnorePathSlashes } from "../../core/ignore-paths.js";
import { loadOntologyFile } from "../../core/loader-truth.js";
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

/**
 * 合并恢复前后的排除范围（AC-R24-06「恢复先按当前排除与读权重查，仍排除就仍看不到」）：
 * 取并集（更严方向）——快照里被放开的目录在恢复后仍受恢复前的排除约束。按
 * （source_root, 规范化前缀）去重，快照既有条目在前（保留其 added_at），恢复前条目补余。
 */
function mergeIgnorePathScopes(
  prevEntries: readonly IgnorePathEntry[],
  restoredEntries: readonly IgnorePathEntry[],
): IgnorePathEntry[] {
  const seen = new Set<string>();
  const merged: IgnorePathEntry[] = [];
  const push = (entry: IgnorePathEntry) => {
    const sourceRoot = entry.source_root ?? "default";
    const key = `${sourceRoot}|${stripIgnorePathSlashes(entry.path_prefix)}`;
    if (seen.has(key)) return;
    seen.add(key);
    merged.push({
      source_root: sourceRoot,
      path_prefix: entry.path_prefix,
      added_at: entry.added_at,
    });
  };
  for (const entry of restoredEntries) push(entry);
  for (const entry of prevEntries) push(entry);
  return merged;
}

/** 排除范围是否一致（按 source_root + 规范化前缀的集合比较，不比顺序）。 */
function sameIgnorePathScopes(
  a: readonly IgnorePathEntry[],
  b: readonly IgnorePathEntry[],
): boolean {
  const keyOf = (entry: IgnorePathEntry): string =>
    `${entry.source_root ?? "default"}|${stripIgnorePathSlashes(entry.path_prefix)}`;
  const left = new Set(a.map(keyOf));
  const right = new Set(b.map(keyOf));
  if (left.size !== right.size) return false;
  for (const key of left) {
    if (!right.has(key)) return false;
  }
  return true;
}

/**
 * 恢复后的排除重查与清理（AC-R24-06 / 契约 06 §证据留存与恢复）：逐条 collab 观察定位
 * （含运行态之外的残留文档）按合并后更严范围核验，仍排除的文档按 W2 清理口径原子清空
 * ——脱敏定位、删完成水位、事件精确失效并级联、清片段原文（经 sanitizeExcludedDocument
 * 单事务，幂等可重跑）。任一文档失败即抛错（fail-closed），绝不带病放行。
 */
function sanitizeExcludedEvidenceAfterRestore(
  collab: CollabSqliteEngine,
  libraryId: string,
  ignorePaths: readonly IgnorePathEntry[],
  resolveEventDate?: ReturnType<typeof createPassageEventDateResolver>,
): number {
  const rows = collab.db
    .prepare("SELECT DISTINCT document_id, relative_path FROM source_versions WHERE library_id = ?")
    .all(libraryId) as Array<{ document_id: string; relative_path: string }>;
  const writer = createEvidenceWriter({ collab, libraryId });
  const now = new Date().toISOString();
  let sanitized = 0;
  for (const row of rows) {
    if (!isBlacklistedRelPath(row.relative_path, ignorePaths)) continue;
    // 日期解析器透传（passages 投影）：重验缺日期会把「批内正文日期可证」误判为先后不明。
    const cleared = writer.sanitizeExcludedDocument(row.document_id, now, { resolveEventDate });
    sanitized += cleared;
  }
  return sanitized;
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
      // AC-R24-06：恢复前先取当前排除限制与当前 ontology 真身（快照可能比当前库更旧、
      // 更松，甚至不含 ontology.yaml）。更严范围（并集）合并必须在物理替换的安全窗口内
      // 落盘（finalizeInstalled：备份还在、交换标记未清），失败整体回滚——绝不存在
      // 「新内容已替换、限制未落盘」的中间态，异常重启也不会丢失排除限制。
      const prevOntology = deps.store.getOntology();
      const prevIgnorePaths = prevOntology.ignore_paths;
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
          finalizeInstalled: async () => {
            // 安装后的磁盘即恢复结果：包内 ontology.yaml 存在则在其上合并；包内没有
            //（loaded.exists=false）时磁盘现状是默认空排除、落盘底稿取恢复前 ontology
            // 真身（保留 domains 等既有内容）——排除限制绝不随快照回退或丢失。
            // 合并后与磁盘现状一致则零写入（不改包内既有文件）。
            const loaded = loadOntologyFile(deps.libraryRealDir);
            const restoredScopes = loaded.exists ? loaded.file.ignore_paths : [];
            const baseOntology = loaded.exists ? loaded.file : prevOntology;
            const mergedIgnorePaths = mergeIgnorePathScopes(prevIgnorePaths, restoredScopes);
            if (!sameIgnorePathScopes(mergedIgnorePaths, restoredScopes)) {
              await deps.command.persistOntologyUnlocked({
                ...baseOntology,
                ignore_paths: mergedIgnorePaths,
              });
            }
          },
        });
      } finally {
        deps.collab.reopen();
      }
      // 替换与限制落盘都已在安全窗口内完成：此刻磁盘 ontology 即合并后的更严范围，
      // rebuildFromDisk 装载的运行态与磁盘一致——读者从不经过「排除被放开」的中间态。
      const mergedIgnorePaths = loadOntologyFile(deps.libraryRealDir).file.ignore_paths;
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
      // 恢复后按更严范围重查并清理：仍排除的文档零回读（旧包零回读、自动整理零发送）。
      sanitizeExcludedEvidenceAfterRestore(
        deps.collab,
        deps.libraryId,
        mergedIgnorePaths,
        createPassageEventDateResolver(deps.store.passages),
      );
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
