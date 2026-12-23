import {
  CheesesError,
  type DocumentSyncStatus,
  SPEC_VERSION,
  type SourceDocument,
  type SourceDocumentEntry,
  type WikilinkOccurrence,
} from "@cheeses/shared";
import { assertSourceFilePath } from "../boot/sandbox.js";
import { invalidateEventsOnSourceRemoval } from "./collab-evidence-removal-hook.js";
import { invalidateEventsOnAuthorChange } from "./collab-evidence-visibility-hook.js";
import type { CommandKernel } from "./command.js";
import { isBlacklistedRelPath } from "./ignore-paths.js";
import { loadSourcesFile } from "./loader-truth.js";
import { serializeYamlFile } from "./loader-yaml.js";
import { resolveDocumentAuthorFromDirs } from "./member-source-dirs.js";

export interface SourceDocumentBatchUpsert {
  readonly entry: SourceDocumentEntry;
  readonly runtimeInfo: {
    readonly content_hash: string;
    readonly status: DocumentSyncStatus;
    readonly content_markdown?: string;
    readonly wikilinks?: WikilinkOccurrence[];
  };
}

/** 扫描有权改写的真身字段：路径 / 标题 / 基线 / 时间戳。 */
export type ScannedSourceFields = Omit<SourceDocumentEntry, "source_root" | "author_user_id"> & {
  readonly last_scanned_at: string;
};

/**
 * 由既有真身条目合成扫描后的条目：只覆盖扫描维护的字段，`author_user_id` 与 `source_root`
 * 原样保留（契约 06 §sources.yaml、AC-R17-01：未归成员目录的文档保留指派或显式 `null`
 * 供认领）。`author_user_id` 一旦缺失，运行时会回退首位主所有者，等同抹掉指派。
 */
export function buildScannedSourceEntry(
  prior: SourceDocumentEntry | undefined,
  scanned: ScannedSourceFields,
): SourceDocumentEntry {
  return { ...prior, ...scanned };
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
  const ontology = kernel.store.getOntology();
  const derivedAuthor = resolveDocumentAuthorFromDirs(
    entry.relative_path,
    ontology.member_source_dirs,
    entry.author_user_id,
    kernel.collab?.getPrimaryOwnerUserId() ?? null,
  );
  return {
    ...entry,
    source_root: entry.source_root ?? "default",
    mount_status: "mounted",
    excluded_by_blacklist: isBlacklistedRelPath(entry.relative_path, ontology.ignore_paths),
    author_user_id: derivedAuthor.author_user_id,
    author_locked: derivedAuthor.author_locked,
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
  // v3.7 W5（AC-R24-05）：来源删除即时持久失效（sources.yaml 已先行提交；独立事务安全降级）。
  invalidateEventsOnSourceRemoval(kernel, removeIds);

  for (const item of upserts) {
    const sourceDoc = toRuntimeSourceDocument(
      kernel,
      item.entry,
      item.runtimeInfo.content_hash,
      item.runtimeInfo.status,
    );
    const existing = kernel.store.documentsById.get(sourceDoc.id);
    const unchangedIndexFields =
      existing !== undefined &&
      existing.document.source_root === sourceDoc.source_root &&
      existing.document.relative_path === sourceDoc.relative_path &&
      existing.document.title === sourceDoc.title &&
      existing.document.content_hash === sourceDoc.content_hash &&
      existing.document.acknowledged_hash === sourceDoc.acknowledged_hash &&
      existing.document.status === sourceDoc.status &&
      existing.document.mount_status === sourceDoc.mount_status &&
      existing.document.excluded_by_blacklist === sourceDoc.excluded_by_blacklist &&
      existing.document.author_user_id === sourceDoc.author_user_id &&
      existing.document.ingested_at === sourceDoc.ingested_at &&
      existing.document.acknowledged_at === sourceDoc.acknowledged_at;

    if (unchangedIndexFields) {
      // 除 last_scanned_at 外全部索引与权限字段一致：仅刷新内存快照，避免对未变文档重复执行单篇 SQLite/FTS5 写事务（F8）。
      kernel.store.documentsById.set(sourceDoc.id, {
        ...existing,
        document: sourceDoc,
        content_markdown: item.runtimeInfo.content_markdown ?? existing.content_markdown,
        wikilinks: item.runtimeInfo.wikilinks ?? existing.wikilinks,
      });
      continue;
    }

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
  // v3.7 W5（AC-R24-05）：同口径来源删除即时持久失效（精确到对、级联下游、终态不复活）。
  invalidateEventsOnSourceRemoval(kernel, missingIds);

  return removedPaths;
}

/**
 * 更新未归属成员私有目录的文档作者（ADR-094：`PATCH /api/documents/:id/author`）：
 * 若文档落入 `ontology.yaml#member_source_dirs[]`，作者由目录规则锁定，硬拒返 409。
 */
export async function updateSourceDocumentAuthorImpl(
  kernel: CommandKernel,
  id: string,
  authorUserId: string | null,
): Promise<SourceDocument> {
  const runtimeDoc = kernel.store.getDocumentById(id);
  if (!runtimeDoc) {
    throw new CheesesError(404, "NOT_FOUND", "未找到对应的原始文档。");
  }
  const ontology = kernel.store.getOntology();
  const derived = resolveDocumentAuthorFromDirs(
    runtimeDoc.document.relative_path,
    ontology.member_source_dirs,
    runtimeDoc.document.author_user_id,
  );
  if (derived.author_locked) {
    throw new CheesesError(
      409,
      "AUTHOR_LOCKED_BY_MEMBER_DIR",
      "该文档位于成员私有目录下，归属作者已由目录规则锁定，无法手动更改。",
    );
  }

  const loaded = loadSourcesFile(kernel.libraryRealDir);
  const docs = loaded.exists ? [...loaded.file.documents] : [];
  const idx = docs.findIndex((d) => d.id === id);
  if (idx === -1) {
    throw new CheesesError(404, "NOT_FOUND", "sources.yaml 基线表中未找到对应的文档记录。");
  }

  const updatedEntry: SourceDocumentEntry = {
    ...docs[idx]!,
    author_user_id: authorUserId,
  };
  docs[idx] = updatedEntry;

  await kernel.atomicWriteRel(
    "ontology/sources.yaml",
    serializeYamlFile({
      spec_version: SPEC_VERSION,
      documents: docs,
    }),
  );

  const updatedSourceDoc = toRuntimeSourceDocument(
    kernel,
    updatedEntry,
    runtimeDoc.document.content_hash,
    runtimeDoc.document.status,
  );
  kernel.store.setRuntimeDocument({
    ...runtimeDoc,
    document: updatedSourceDoc,
  });

  // v3.7 W5（AC-R24-05）：归属变更即时失效（原读者失去可读性才触发；同值重试零误伤）。
  invalidateEventsOnAuthorChange(
    kernel,
    id,
    runtimeDoc.document.author_user_id ?? null,
    authorUserId,
  );
  return updatedSourceDoc;
}
