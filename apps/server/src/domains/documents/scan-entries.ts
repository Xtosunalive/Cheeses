import crypto from "node:crypto";
import fs from "node:fs";
import type { AutoMovedDocument, SourceDocument, SourceDocumentEntry } from "@cheeses/shared";
import { assertPathInSandbox, assertSourceFilePath } from "../../boot/sandbox.js";
import { type SourceDocumentBatchUpsert, buildScannedSourceEntry } from "../../core/command.js";
import { sha256Hex } from "../../core/loader-truth.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import { detectMovedDocuments } from "./scan-moves.js";
import { extractDocumentTitle } from "./scanner.js";

interface UnregisteredDiskFile {
  readonly relPath: string;
  readonly rawMarkdown: string;
  readonly contentHash: string;
}

/** 纯函数：根据已有运行态条目（或新建）构造单个文档的批量 upsert 载荷。 */
export function buildUpsertForDocument(input: {
  readonly safeRelPath: string;
  readonly rawMarkdown: string;
  readonly contentHash: string;
  readonly title: string;
  readonly scanNow: string;
  readonly existingRuntime?: RuntimeDocument;
  readonly priorEntry?: SourceDocumentEntry;
  readonly newId?: string;
}): SourceDocumentBatchUpsert {
  const {
    safeRelPath,
    rawMarkdown,
    contentHash,
    title,
    scanNow,
    existingRuntime,
    priorEntry,
    newId,
  } = input;
  if (existingRuntime) {
    const prev: SourceDocument = existingRuntime.document;
    const status = contentHash === prev.acknowledged_hash ? "synced" : "drifted";
    const preservedWikilinks = contentHash === prev.content_hash ? existingRuntime.wikilinks : [];
    return {
      entry: buildScannedSourceEntry(priorEntry, {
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
    };
  }
  return {
    entry: {
      id: newId ?? crypto.randomUUID(),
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
  };
}

/** 扫描缺失文档与未登记磁盘文件的同哈希移动匹配（含移入黑名单目录）。 */
export function resolveMissingAndMovedDocuments(input: {
  readonly libraryRealDir: string;
  readonly store: ReadModelStore;
  readonly sourcesDocuments: readonly SourceDocumentEntry[];
  readonly eligibleRelPaths: readonly string[];
  readonly blacklistedRelPaths: readonly string[];
  readonly previousDocHashes: ReadonlyMap<string, string>;
  readonly initialMissingIds: readonly string[];
  readonly scanNow: string;
}): {
  readonly batchUpserts: SourceDocumentBatchUpsert[];
  readonly autoMovedDocs: AutoMovedDocument[];
  readonly handledRelPaths: Set<string>;
  readonly remainingMissingIds: string[];
} {
  const {
    libraryRealDir,
    store,
    sourcesDocuments,
    eligibleRelPaths,
    blacklistedRelPaths,
    previousDocHashes,
    initialMissingIds,
    scanNow,
  } = input;
  const handledRelPaths = new Set<string>();
  if (initialMissingIds.length === 0) {
    return {
      batchUpserts: [],
      autoMovedDocs: [],
      handledRelPaths,
      remainingMissingIds: [],
    };
  }

  const missingIdSet = new Set(initialMissingIds);
  const missingEntries = sourcesDocuments.filter((entry) => missingIdSet.has(entry.id));
  const unregisteredDiskFiles: UnregisteredDiskFile[] = [];
  for (const relPath of [...eligibleRelPaths, ...blacklistedRelPaths]) {
    if (store.getDocumentByRelPath(relPath)) continue;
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
  for (const relPath of moved.handledRelPaths) {
    handledRelPaths.add(relPath);
  }
  return {
    batchUpserts: moved.batchUpserts,
    autoMovedDocs: moved.autoMovedDocs,
    handledRelPaths,
    remainingMissingIds: moved.remainingMissingIds,
  };
}

/** 逐篇读取合格文件并生成批量 upsert 与已扫描路径集。 */
export function scanEligibleDocumentEntries(input: {
  readonly libraryRealDir: string;
  readonly store: ReadModelStore;
  readonly eligibleRelPaths: readonly string[];
  readonly handledRelPaths: ReadonlySet<string>;
  readonly priorEntriesById: ReadonlyMap<string, SourceDocumentEntry>;
  readonly scanNow: string;
}): {
  readonly batchUpserts: SourceDocumentBatchUpsert[];
  readonly scannedRelPathSet: Set<string>;
} {
  const { libraryRealDir, store, eligibleRelPaths, handledRelPaths, priorEntriesById, scanNow } =
    input;
  const batchUpserts: SourceDocumentBatchUpsert[] = [];
  const scannedRelPathSet = new Set<string>(handledRelPaths);

  for (const relPath of eligibleRelPaths) {
    if (handledRelPaths.has(relPath)) continue;
    const { absPath, relPath: safeRelPath } = assertSourceFilePath(libraryRealDir, relPath, {
      requireMarkdown: true,
    });
    const rawMarkdown = fs.readFileSync(absPath, "utf8");
    const contentHash = sha256Hex(rawMarkdown);
    const title = extractDocumentTitle(rawMarkdown, safeRelPath);
    const existingRuntime = store.getDocumentByRelPath(safeRelPath);
    batchUpserts.push(
      buildUpsertForDocument({
        safeRelPath,
        rawMarkdown,
        contentHash,
        title,
        scanNow,
        existingRuntime,
        priorEntry: existingRuntime ? priorEntriesById.get(existingRuntime.document.id) : undefined,
      }),
    );
    scannedRelPathSet.add(safeRelPath);
  }

  return { batchUpserts, scannedRelPathSet };
}
