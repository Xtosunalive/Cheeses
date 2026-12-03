import {
  CheesesError,
  type DocumentSyncStatus,
  SPEC_VERSION,
  type SourceDocument,
  type SourceDocumentEntry,
  type WikilinkOccurrence,
} from "@cheeses/shared";
import { assertSourceFilePath } from "../boot/sandbox.js";
import type { CommandKernel } from "./command.js";
import { isBlacklistedRelPath } from "./ignore-paths.js";
import { loadSourcesFile } from "./loader-truth.js";
import { serializeYamlFile } from "./loader-yaml.js";

export interface SourceDocumentBatchUpsert {
  readonly entry: SourceDocumentEntry;
  readonly runtimeInfo: {
    readonly content_hash: string;
    readonly status: DocumentSyncStatus;
    readonly content_markdown?: string;
    readonly wikilinks?: WikilinkOccurrence[];
  };
}

/**
 * ADR-039 三维正交投影装配：sources.yaml 条目 → 运行时 SourceDocument。
 * - `source_root` 缺省按 "default" 解析（真身序列化不注入默认值）；
 * - `0.2` 全部文档位于已挂载主库根（mount_status 恒 "mounted"，外部源归 1.1+）；
 * - `excluded_by_blacklist` 依据 store 内 `ontology.yaml#ignore_paths` 现算（EC-05 叠加）。
 */
function toRuntimeSourceDocument(
  kernel: CommandKernel,
  entry: SourceDocumentEntry,
  contentHash: string,
  status: DocumentSyncStatus,
): SourceDocument {
  return {
    ...entry,
    source_root: entry.source_root ?? "default",
    mount_status: "mounted",
    excluded_by_blacklist: isBlacklistedRelPath(
      entry.relative_path,
      kernel.store.getOntology().ignore_paths,
    ),
    content_hash: contentHash,
    status,
  };
}

/**
 * Source document baseline write implementations (`ontology/sources.yaml`).
 * None of these bump `ontology_version` (contract 06 §四). Each runs UNLOCKED inside
 * the Command serial queue.
 */

export async function syncSourcesBatchImpl(
  kernel: CommandKernel,
  options: {
    readonly upserts: readonly SourceDocumentBatchUpsert[];
    readonly removeIds: readonly string[];
  },
): Promise<{ readonly removedPaths: string[] }> {
  const { upserts, removeIds } = options;
  for (const item of upserts) {
    assertSourceFilePath(kernel.libraryRealDir, item.entry.relative_path);
  }

  const loaded = loadSourcesFile(kernel.libraryRealDir);
  const removeIdSet = new Set(removeIds);
  const removedPaths: string[] = [];
  const currentDocs: SourceDocumentEntry[] = [];

  if (loaded.exists) {
    for (const doc of loaded.file.documents) {
      if (removeIdSet.has(doc.id)) {
        removedPaths.push(doc.relative_path);
      } else {
        currentDocs.push(doc);
      }
    }
  }

  for (const item of upserts) {
    const existingIdx = currentDocs.findIndex(
      (d) => d.id === item.entry.id || d.relative_path === item.entry.relative_path,
    );
    if (existingIdx >= 0) {
      currentDocs[existingIdx] = item.entry;
    } else {
      currentDocs.push(item.entry);
    }
  }

  if (upserts.length > 0 || removedPaths.length > 0) {
    await kernel.atomicWriteRel(
      "ontology/sources.yaml",
      serializeYamlFile({
        spec_version: SPEC_VERSION,
        documents: currentDocs,
      }),
    );
  }

  for (const id of removeIdSet) {
    kernel.store.removeRuntimeDocument(id);
  }

  for (const item of upserts) {
    const sourceDoc = toRuntimeSourceDocument(
      kernel,
      item.entry,
      item.runtimeInfo.content_hash,
      item.runtimeInfo.status,
    );
    kernel.store.setRuntimeDocument({
      document: sourceDoc,
      content_markdown: item.runtimeInfo.content_markdown,
      wikilinks: item.runtimeInfo.wikilinks ?? [],
    });
  }

  return { removedPaths };
}

export async function upsertSourceDocumentImpl(
  kernel: CommandKernel,
  entry: SourceDocumentEntry,
  runtimeInfo: {
    readonly content_hash: string;
    readonly status: DocumentSyncStatus;
    readonly content_markdown?: string;
    readonly wikilinks?: WikilinkOccurrence[];
  },
): Promise<SourceDocument> {
  assertSourceFilePath(kernel.libraryRealDir, entry.relative_path);

  const loaded = loadSourcesFile(kernel.libraryRealDir);
  const currentDocs = loaded.exists ? [...loaded.file.documents] : [];
  const existingIdx = currentDocs.findIndex(
    (d) => d.id === entry.id || d.relative_path === entry.relative_path,
  );

  if (existingIdx >= 0) {
    currentDocs[existingIdx] = entry;
  } else {
    currentDocs.push(entry);
  }

  const updatedFile = {
    spec_version: SPEC_VERSION,
    documents: currentDocs,
  };
  await kernel.atomicWriteRel("ontology/sources.yaml", serializeYamlFile(updatedFile));

  const sourceDoc = toRuntimeSourceDocument(
    kernel,
    entry,
    runtimeInfo.content_hash,
    runtimeInfo.status,
  );
  kernel.store.setRuntimeDocument({
    document: sourceDoc,
    content_markdown: runtimeInfo.content_markdown,
    wikilinks: runtimeInfo.wikilinks ?? [],
  });
  return sourceDoc;
}

export async function acknowledgeSourceDocumentImpl(
  kernel: CommandKernel,
  id: string,
  currentDiskHash: string,
): Promise<SourceDocument> {
  const runtimeDoc = kernel.store.getDocumentById(id);
  if (!runtimeDoc) {
    throw new CheesesError(404, "NOT_FOUND", "未找到对应的原始文档。");
  }

  const now = new Date().toISOString();
  const loaded = loadSourcesFile(kernel.libraryRealDir);
  const docs = loaded.exists ? [...loaded.file.documents] : [];
  const idx = docs.findIndex((d) => d.id === id);
  if (idx === -1) {
    throw new CheesesError(404, "NOT_FOUND", "sources.yaml 基线表中未找到对应的文档记录。");
  }

  const updatedEntry: SourceDocumentEntry = {
    ...docs[idx]!,
    acknowledged_hash: currentDiskHash,
    acknowledged_at: now,
    last_scanned_at: now,
  };
  docs[idx] = updatedEntry;

  await kernel.atomicWriteRel(
    "ontology/sources.yaml",
    serializeYamlFile({
      spec_version: SPEC_VERSION,
      documents: docs,
    }),
  );

  // 基线更新（drifted → synced）后按当前黑名单现算三维投影：移出黑名单不丢同步态
  const updatedSourceDoc = toRuntimeSourceDocument(kernel, updatedEntry, currentDiskHash, "synced");
  kernel.store.setRuntimeDocument({
    document: updatedSourceDoc,
    content_markdown: runtimeDoc.content_markdown,
    wikilinks: runtimeDoc.wikilinks,
  });

  return updatedSourceDoc;
}

export async function removeMissingSourceDocumentsImpl(
  kernel: CommandKernel,
  missingIds: readonly string[],
): Promise<string[]> {
  if (missingIds.length === 0) {
    return [];
  }
  const idSet = new Set(missingIds);
  const loaded = loadSourcesFile(kernel.libraryRealDir);
  if (!loaded.exists) {
    return [];
  }

  const removedPaths: string[] = [];
  const remaining: SourceDocumentEntry[] = [];

  for (const doc of loaded.file.documents) {
    if (idSet.has(doc.id)) {
      removedPaths.push(doc.relative_path);
    } else {
      remaining.push(doc);
    }
  }

  if (removedPaths.length === 0) {
    return [];
  }

  await kernel.atomicWriteRel(
    "ontology/sources.yaml",
    serializeYamlFile({
      spec_version: SPEC_VERSION,
      documents: remaining,
    }),
  );

  for (const id of idSet) {
    kernel.store.removeRuntimeDocument(id);
  }

  return removedPaths;
}
