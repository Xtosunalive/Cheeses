import path from "node:path";
import type { AutoMovedDocument, SourceDocumentEntry } from "@cheeses/shared";
import { type SourceDocumentBatchUpsert, buildScannedSourceEntry } from "../../core/command.js";
import { extractDocumentTitle } from "./scanner.js";

/**
 * 扫描改名/移动识别纯逻辑（从 `domains/documents/scan.ts` 拆出，零行为变化）。
 * Pass 1：同名 + 同内容哈希（跨目录移动）；Pass 2：任意文件名 + 同内容哈希（纯改名）。
 */
export interface MovedMatchResult {
  readonly batchUpserts: SourceDocumentBatchUpsert[];
  readonly autoMovedDocs: AutoMovedDocument[];
  readonly handledRelPaths: Set<string>;
  readonly remainingMissingIds: string[];
}

export function detectMovedDocuments(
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
