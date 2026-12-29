import type { IgnorePathEntry } from "@cheeses/shared";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { extractDocumentLinks } from "./document-link-extract.js";
import type {
  DocumentLinkIndex,
  DocumentLinkSnapshot,
  IndexedDocumentLink,
  ParsedDocCacheEntry,
} from "./document-link-index.js";
import {
  type ExcludedLinkTargetIdentity,
  type LinkTargetCatalogEntry,
  buildLinkTargetCatalog,
  extractFrontmatterTitleAlias,
  normalizeLinkRelPathKey,
  resolveDocumentLinkTarget,
} from "./document-link-target.js";
import { walkEligibleSourceFiles } from "./scanner.js";

/**
 * 内存文档引用索引增量刷新与原子发布（M36 / ADR-116 / VAL-19）：
 * - 未变文档复用解析缓存，仅重解析变化来源；
 * - 传入 `libraryRealDir` 时同步采集磁盘上已排除目录的 `.md` 安全清单与目录完整度 `catalogComplete`；
 * - 目标改名、删除或新增同名/排除目录时对所有来源重新消歧，并原子发布正反向两个方向。
 */
export interface RefreshDocumentLinkIndexOptions {
  readonly libraryRealDir?: string;
  readonly extraExcludedRelPaths?: Iterable<string>;
  readonly catalogComplete?: boolean;
}

export function refreshDocumentLinkIndex(
  index: DocumentLinkIndex,
  store: Pick<ReadModelStore, "documentsById" | "getOntology">,
  options: RefreshDocumentLinkIndexOptions = {},
): DocumentLinkSnapshot {
  const ignorePaths: readonly IgnorePathEntry[] = store.getOntology().ignore_paths ?? [];
  const nextCache = new Map<string, ParsedDocCacheEntry>();
  const catalogEntries: LinkTargetCatalogEntry[] = [];
  const excludedRelPaths = new Set<string | ExcludedLinkTargetIdentity>(
    options.extraExcludedRelPaths ?? [],
  );
  let catalogComplete = options.catalogComplete ?? true;

  if (options.libraryRealDir) {
    try {
      const walked = walkEligibleSourceFiles(options.libraryRealDir, ignorePaths);
      for (const rel of walked.blacklistedRelPaths) {
        excludedRelPaths.add({
          relative_path: rel,
          title_alias: index.getTitleAlias(rel),
        });
      }
      if (!walked.catalogComplete) {
        catalogComplete = false;
      }
    } catch {
      catalogComplete = false;
    }
  }

  const activeSources: Array<{
    readonly docId: string;
    readonly relPath: string;
    readonly parsed: ReturnType<typeof extractDocumentLinks>;
  }> = [];

  for (const runtimeDoc of store.documentsById.values()) {
    const doc = runtimeDoc.document;
    if (doc.mount_status !== "mounted") continue;
    if (doc.excluded_by_blacklist || isBlacklistedRelPath(doc.relative_path, ignorePaths)) {
      excludedRelPaths.add({
        relative_path: doc.relative_path,
        title: doc.title,
        title_alias: extractFrontmatterTitleAlias(runtimeDoc.content_markdown ?? ""),
      });
      continue;
    }
    const contentHash = doc.content_hash ?? doc.acknowledged_hash;
    const cached = index.getCachedParse(doc.id, contentHash);
    const parsed = cached?.parsed ?? extractDocumentLinks(runtimeDoc.content_markdown ?? "");
    const titleAlias =
      cached?.title_alias ?? extractFrontmatterTitleAlias(runtimeDoc.content_markdown ?? "");
    nextCache.set(doc.id, { content_hash: contentHash, parsed, title_alias: titleAlias });
    catalogEntries.push({
      document_id: doc.id,
      relative_path: doc.relative_path,
      title: doc.title,
      title_alias: titleAlias,
      subpaths: parsed.subpaths,
    });
    activeSources.push({ docId: doc.id, relPath: doc.relative_path, parsed });
  }

  const catalog = buildLinkTargetCatalog(catalogEntries, excludedRelPaths, catalogComplete);
  const titleAliasesByRelPath = new Map<string, string | null>();
  for (const entry of catalogEntries) {
    titleAliasesByRelPath.set(
      normalizeLinkRelPathKey(entry.relative_path),
      entry.title_alias ?? null,
    );
  }
  const outgoingBySourceId = new Map<string, IndexedDocumentLink[]>();
  const incomingByTargetId = new Map<string, IndexedDocumentLink[]>();

  for (const src of activeSources) {
    const outgoing: IndexedDocumentLink[] = [];
    for (const link of src.parsed.links) {
      const resolved = resolveDocumentLinkTarget(src.relPath, link, catalog);
      const record: IndexedDocumentLink = {
        source_document_id: src.docId,
        target_document_id: resolved.target_document_id,
        status: resolved.status,
        link_kind: link.link_kind,
        source_line: link.line,
        source_column: link.column,
        source_offset: link.offset,
        raw_target: link.raw_target,
        display_text: link.display_text,
        excerpt: link.excerpt,
        subpath_kind: link.subpath_kind,
        subpath: link.subpath,
        target_line: resolved.target_line,
        target_subpath_missing: resolved.target_subpath_missing,
      };
      outgoing.push(record);

      if (
        resolved.status === "resolved" &&
        resolved.target_document_id &&
        resolved.target_document_id !== src.docId
      ) {
        const list = incomingByTargetId.get(resolved.target_document_id) ?? [];
        list.push(record);
        incomingByTargetId.set(resolved.target_document_id, list);
      }
    }
    if (outgoing.length > 0) {
      outgoingBySourceId.set(src.docId, outgoing);
    }
  }

  return index.publish(nextCache, outgoingBySourceId, incomingByTargetId, titleAliasesByRelPath);
}
