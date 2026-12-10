import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  type AutoMovedDocument,
  CheesesError,
  type InvalidConceptSummary,
  type ScanLibraryResponse,
  type SourceDocumentEntry,
} from "@cheeses/shared";
import { assertPathInSandbox, assertSourceFilePath } from "../../boot/sandbox.js";
import {
  type CommandService,
  type SourceDocumentBatchUpsert,
  buildScannedSourceEntry,
} from "../../core/command.js";
import { realignStoredEvidencePaths } from "../../core/concept-evidence-paths.js";
import { isPendingEvidenceQuarantined } from "../../core/ignore-paths.js";
import { loadSourcesFile, sha256Hex } from "../../core/loader-truth.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { DiscovererPort } from "../discovery/index.js";
import {
  extractDocumentTitle,
  refreshDiscoveryForAllActiveDocuments,
  walkEligibleSourceFiles,
} from "./scanner.js";

/**
 * Full library scan kernel (`POST /api/library/scan` + watcher/boot/blacklist 自动同步内核):
 * 1) Reloads all truth files & concepts (including `invalid`), cascade-cleaning dangling relations via Command
 * 2) Evicts missing documents from `ontology/sources.yaml` via Command (ADR-039：黑名单原地
 *    冻结文档文件仍在盘，绝不进入 missing 集合，sources.yaml 条目与 acknowledged_hash 冻结保留)
 * 3) Scans all non-product & non-blacklisted `.md` files, skipping non-md & >10MB；同哈希
 *    改名/移动（含移入黑名单目录）保 UUID——移入黑名单的条目按新路径冻结重挂。改写条目只
 *    覆盖扫描字段（路径 / 标题 / 基线 / 时间戳），`author_user_id` 与 `source_root` 原样保留
 * 4) Refreshes AST wikilink discovery for all active documents (filtering `decisions.yaml`,
 *    黑名单文档整份跳过——不产 wikilinks / pending)
 *
 * Executes end-to-end inside `CommandService.runExclusive(...)` serial queue so scans never
 * interleave with concept/relation writes or concurrent scans, and commits all source changes
 * via a single atomic `ontology/sources.yaml` batch replacement.
 */

interface MovedMatchResult {
  readonly batchUpserts: SourceDocumentBatchUpsert[];
  readonly autoMovedDocs: AutoMovedDocument[];
  readonly handledRelPaths: Set<string>;
  readonly remainingMissingIds: string[];
}

/**
 * Before evicting missing documents, detects moved/renamed files with identical content hash
 * so document UUID, decisions.yaml rejections, and certified concept evidence stay intact.
 * Pass 1: exact basename + content hash match (moving file to another directory).
 * Pass 2: content hash match regardless of filename (file renamed with unchanged content).
 */
function detectMovedDocuments(
  missingEntries: SourceDocumentEntry[],
  unregisteredDiskFiles: Array<{
    readonly relPath: string;
    readonly rawMarkdown: string;
    readonly contentHash: string;
  }>,
  previousDocHashes: ReadonlyMap<string, string>,
  scanNow: string,
): MovedMatchResult {
  const batchUpserts: SourceDocumentBatchUpsert[] = [];
  const autoMovedDocs: AutoMovedDocument[] = [];
  const handledRelPaths = new Set<string>();
  let remainingMissingIds = missingEntries.map((entry) => entry.id);

  const claimedDiskPaths = new Set<string>();
  const matchedPairs = new Map<
    string,
    {
      readonly entry: SourceDocumentEntry;
      readonly diskFile: (typeof unregisteredDiskFiles)[number];
    }
  >();

  const matchesHash = (entry: SourceDocumentEntry, diskHash: string): boolean => {
    if (diskHash === entry.acknowledged_hash) {
      return true;
    }
    const prevHash = previousDocHashes.get(entry.id);
    return prevHash !== undefined && diskHash === prevHash;
  };

  for (const entry of missingEntries) {
    const oldBase = path.basename(entry.relative_path);
    const found = unregisteredDiskFiles.find(
      (f) =>
        !claimedDiskPaths.has(f.relPath) &&
        path.basename(f.relPath) === oldBase &&
        matchesHash(entry, f.contentHash),
    );
    if (found) {
      claimedDiskPaths.add(found.relPath);
      matchedPairs.set(entry.id, { entry, diskFile: found });
    }
  }

  for (const entry of missingEntries) {
    if (matchedPairs.has(entry.id)) {
      continue;
    }
    const found = unregisteredDiskFiles.find(
      (f) => !claimedDiskPaths.has(f.relPath) && matchesHash(entry, f.contentHash),
    );
    if (found) {
      claimedDiskPaths.add(found.relPath);
      matchedPairs.set(entry.id, { entry, diskFile: found });
    }
  }

  for (const { entry, diskFile } of matchedPairs.values()) {
    const status = diskFile.contentHash === entry.acknowledged_hash ? "synced" : "drifted";
    const title = extractDocumentTitle(diskFile.rawMarkdown, diskFile.relPath);
    batchUpserts.push({
      entry: buildScannedSourceEntry(entry, {
        id: entry.id,
        relative_path: diskFile.relPath,
        title,
        acknowledged_hash: entry.acknowledged_hash,
        ingested_at: entry.ingested_at,
        acknowledged_at: entry.acknowledged_at,
        last_scanned_at: scanNow,
      }),
      runtimeInfo: {
        content_hash: diskFile.contentHash,
        status,
        content_markdown: diskFile.rawMarkdown,
        wikilinks: [],
      },
    });
    autoMovedDocs.push({
      from_path: entry.relative_path,
      to_path: diskFile.relPath,
    });
    handledRelPaths.add(diskFile.relPath);
  }
  remainingMissingIds = remainingMissingIds.filter((id) => !matchedPairs.has(id));

  return { batchUpserts, autoMovedDocs, handledRelPaths, remainingMissingIds };
}

export async function scanLibraryCore(
  libraryRealDir: string,
  store: ReadModelStore,
  command: CommandService,
  discoverer: DiscovererPort,
): Promise<ScanLibraryResponse> {
  return command.runExclusive(async (ctx) => {
    const previousDocHashes = new Map<string, string>();
    for (const [id, runtimeDoc] of store.documentsById) {
      previousDocHashes.set(id, runtimeDoc.document.content_hash);
    }

    const prevConceptShas = new Map<string, string>();
    for (const [id, rec] of store.conceptsById) {
      prevConceptShas.set(id, rec.file_sha256);
    }

    const rebuildResult = await store.rebuildFromDisk({
      cleanDanglingRelations: (danglingIds) => ctx.cleanDanglingRelations(danglingIds),
    });

    if (rebuildResult.load_error) {
      throw new CheesesError(422, "VALIDATION_ERROR", rebuildResult.load_error);
    }

    let externalConceptChanged =
      rebuildResult.auto_removed_concepts.length > 0 ||
      store.conceptsById.size !== prevConceptShas.size;
    if (!externalConceptChanged) {
      for (const [id, rec] of store.conceptsById) {
        if (prevConceptShas.get(id) !== rec.file_sha256) {
          externalConceptChanged = true;
          break;
        }
      }
    }
    if (externalConceptChanged) {
      ctx.recordExternalConceptSync(rebuildResult.auto_removed_concepts.length);
    }

    const ignorePaths = store.getOntology().ignore_paths;
    const { eligibleRelPaths, blacklistedRelPaths, skipped } = walkEligibleSourceFiles(
      libraryRealDir,
      ignorePaths,
    );
    const handledRelPaths = new Set<string>();
    const autoMovedDocs: AutoMovedDocument[] = [];
    const batchUpserts: SourceDocumentBatchUpsert[] = [];
    let remainingMissingIds = [...rebuildResult.missing_document_ids];
    const scanNow = new Date().toISOString();

    // 真身条目是 `author_user_id` 三态（指派 / 显式 null / 从未指派）与 `source_root` 的唯一
    // 出处——运行时文档里的作者已是解析后的有效值，改写条目前先按 id 备好原条目。
    const sourcesLoaded = loadSourcesFile(libraryRealDir);
    const priorEntriesById = new Map(
      sourcesLoaded.file.documents.map((entry) => [entry.id, entry] as const),
    );

    if (remainingMissingIds.length > 0) {
      const missingIdSet = new Set(remainingMissingIds);
      const missingEntries = sourcesLoaded.file.documents.filter((entry) =>
        missingIdSet.has(entry.id),
      );

      // ADR-039：同哈希移动候选同时覆盖「未登记的普通文件」与「位于黑名单目录下的文件」
      // （后者已登记条目冻结在 sources.yaml，此处仅用于把移入黑名单的条目按新路径冻结重挂，
      // 保持 UUID 与 acknowledged_hash 不丢，绝不误清退）。
      const unregisteredDiskFiles: Array<{
        readonly relPath: string;
        readonly rawMarkdown: string;
        readonly contentHash: string;
      }> = [];
      for (const relPath of [...eligibleRelPaths, ...blacklistedRelPaths]) {
        if (store.getDocumentByRelPath(relPath)) {
          continue;
        }
        try {
          const absPath = assertPathInSandbox(libraryRealDir, relPath);
          const rawMarkdown = fs.readFileSync(absPath, "utf8");
          unregisteredDiskFiles.push({
            relPath,
            rawMarkdown,
            contentHash: sha256Hex(rawMarkdown),
          });
        } catch {
          // 防御性跳过越界符号链接或并发消失的候选文件，避免单文件异常阻断整库扫描。
        }
      }

      const moved = detectMovedDocuments(
        missingEntries,
        unregisteredDiskFiles,
        previousDocHashes,
        scanNow,
      );
      batchUpserts.push(...moved.batchUpserts);
      autoMovedDocs.push(...moved.autoMovedDocs);
      for (const relPath of moved.handledRelPaths) {
        handledRelPaths.add(relPath);
      }
      remainingMissingIds = moved.remainingMissingIds;
    }

    const scannedRelPathSet = new Set<string>(handledRelPaths);

    for (const relPath of eligibleRelPaths) {
      if (handledRelPaths.has(relPath)) {
        continue;
      }
      const { absPath, relPath: safeRelPath } = assertSourceFilePath(libraryRealDir, relPath, {
        requireMarkdown: true,
      });
      const rawMarkdown = fs.readFileSync(absPath, "utf8");
      const contentHash = sha256Hex(rawMarkdown);
      const title = extractDocumentTitle(rawMarkdown, safeRelPath);
      const existingRuntime = store.getDocumentByRelPath(safeRelPath);

      if (existingRuntime) {
        const prev = existingRuntime.document;
        const status = contentHash === prev.acknowledged_hash ? "synced" : "drifted";
        const preservedWikilinks =
          contentHash === prev.content_hash ? existingRuntime.wikilinks : [];
        batchUpserts.push({
          entry: buildScannedSourceEntry(priorEntriesById.get(prev.id), {
            id: prev.id,
            relative_path: safeRelPath,
            title,
            acknowledged_hash: prev.acknowledged_hash,
            ingested_at: prev.ingested_at,
            acknowledged_at: prev.acknowledged_at,
            last_scanned_at: scanNow,
          }),
          runtimeInfo: {
            content_hash: contentHash,
            status,
            content_markdown: rawMarkdown,
            wikilinks: preservedWikilinks,
          },
        });
      } else {
        batchUpserts.push({
          entry: {
            id: crypto.randomUUID(),
            relative_path: safeRelPath,
            title,
            acknowledged_hash: contentHash,
            ingested_at: scanNow,
            acknowledged_at: scanNow,
            last_scanned_at: scanNow,
          },
          runtimeInfo: {
            content_hash: contentHash,
            status: "synced",
            content_markdown: rawMarkdown,
            wikilinks: [],
          },
        });
      }
      scannedRelPathSet.add(safeRelPath);
    }

    // Single atomic write of ontology/sources.yaml for the entire scan
    const { removedPaths: autoRemovedDocs } = await ctx.syncSourcesBatch({
      upserts: batchUpserts,
      removeIds: remainingMissingIds,
    });
    // 文档移动 / 改名后同步证据路径快照（#76）：证据以 document_id 关联，路径随现位置保鲜
    await realignStoredEvidencePaths(store, command);

    refreshDiscoveryForAllActiveDocuments(libraryRealDir, store, discoverer);
    const orphanedPendingKeys: string[] = [];
    for (const pending of store.pendingConcepts.values()) {
      if (
        pending.evidence.length > 0 &&
        pending.evidence.every((ev) => !store.getDocumentById(ev.document_id))
      ) {
        orphanedPendingKeys.push(pending.pending_key);
      }
    }
    if (orphanedPendingKeys.length > 0) {
      store.removePendingsWithCascade(orphanedPendingKeys);
    }
    store.setLastScannedAt(scanNow);

    const activeDocs = store.listDocuments();
    // 拉黑冻结期不参与计数（ADR-039 三维正交）：drifted_count 只统计未拉黑文档。
    const driftedCount = activeDocs.filter(
      (d) => !d.document.excluded_by_blacklist && d.document.status === "drifted",
    ).length;

    const invalidConcepts: InvalidConceptSummary[] = [];
    for (const rec of store.conceptsById.values()) {
      if (rec.concept.format_status === "invalid" && rec.format_error) {
        invalidConcepts.push({
          id: rec.concept.id,
          note_path: rec.concept.note_path,
          name: rec.concept.name,
          error: rec.format_error,
        });
      }
    }
    invalidConcepts.sort((a, b) => a.note_path.localeCompare(b.note_path));

    // EC-05「超 10 MB 跳过并记日志」：扫描末尾对跳过清单汇总一条紧凑 stderr 日志
    //（不改变任何 API 响应形状；零跳过时静默，避免每轮同步刷屏）。
    if (skipped.length > 0) {
      const tooLarge = skipped.filter((item) => item.reason === "too_large").length;
      const blacklisted = skipped.filter((item) => item.reason === "blacklisted").length;
      const others = skipped.length - tooLarge - blacklisted;
      process.stderr.write(
        `[cheeses] 本次扫描跳过 ${skipped.length} 个文件（超大 ${tooLarge}、黑名单 ${blacklisted}、其他 ${others}）\n`,
      );
    }

    return {
      scanned_docs: scannedRelPathSet.size,
      drifted_count: driftedCount,
      auto_removed_docs: autoRemovedDocs,
      auto_removed_concepts: rebuildResult.auto_removed_concepts,
      auto_moved_docs: autoMovedDocs,
      auto_cleaned_relations: rebuildResult.auto_cleaned_relations,
      invalid_concepts: invalidConcepts,
      // v1.2.3 红队观察项收口：扫描摘要 pending_count 与文档列表/详情同口径——
      // 证据命中 ignore_paths 的持久化候选按隔离谓词整条剔除（取消排除即恢复）。
      pending_count: countVisiblePendingConcepts(store),
    };
  });
}

/** 可见待确认候选计数（ADR-071 ② 隔离口径；与 tree.ts / detail.ts 同谓词零缓存）。 */
function countVisiblePendingConcepts(store: ReadModelStore): number {
  const ignorePaths = store.getOntology().ignore_paths;
  const resolveDoc = (docId: string) => store.getDocumentById(docId)?.document;
  let count = 0;
  for (const pending of store.pendingConcepts.values()) {
    if (isPendingEvidenceQuarantined(pending.evidence, ignorePaths, resolveDoc)) continue;
    if (
      pending.evidence.length > 0 &&
      pending.evidence.every((ev) => !store.getDocumentById(ev.document_id))
    ) {
      continue;
    }
    count += 1;
  }
  return count;
}
