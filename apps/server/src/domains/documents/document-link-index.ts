import type { DocumentLinkResolutionStatus, DocumentLinkSubpathKind } from "@cheeses/shared";
import type { ExtractedDocumentLinksResult } from "./document-link-extract.js";
import { normalizeLinkRelPathKey } from "./document-link-target.js";

/**
 * 单活动库内存双向文档引用索引（M36 / ADR-116）：
 * - 正向（按来源）与反向（按目标）共享同一批已解析记录，不复制正文与摘录；
 * - 切库或释放时清空，重启从原文重建，不落盘持久表。
 */

export interface IndexedDocumentLink {
  readonly source_document_id: string;
  readonly target_document_id: string | null;
  readonly status: DocumentLinkResolutionStatus;
  readonly link_kind: "wikilink" | "markdown";
  readonly source_line: number;
  readonly source_column: number;
  readonly source_offset: number;
  readonly raw_target: string;
  readonly display_text: string | null;
  readonly excerpt: string;
  readonly subpath_kind: DocumentLinkSubpathKind | null;
  readonly subpath: string | null;
  readonly target_line: number | null;
  readonly target_subpath_missing: boolean;
}

export interface ParsedDocCacheEntry {
  readonly content_hash: string;
  readonly parsed: ExtractedDocumentLinksResult;
  readonly title_alias: string | null;
}

export interface DocumentLinkSnapshot {
  readonly batchVersion: number;
  readonly outgoingBySourceId: ReadonlyMap<string, readonly IndexedDocumentLink[]>;
  readonly incomingByTargetId: ReadonlyMap<string, readonly IndexedDocumentLink[]>;
}

const EMPTY_SNAPSHOT: DocumentLinkSnapshot = {
  batchVersion: 0,
  outgoingBySourceId: new Map(),
  incomingByTargetId: new Map(),
};

export class DocumentLinkIndex {
  private snapshot: DocumentLinkSnapshot = EMPTY_SNAPSHOT;
  private readonly parseCache = new Map<string, ParsedDocCacheEntry>();
  private readonly titleAliasesByRelPath = new Map<string, string>();

  getSnapshot(): DocumentLinkSnapshot {
    return this.snapshot;
  }

  getCachedParse(docId: string, contentHash: string): ParsedDocCacheEntry | undefined {
    const cached = this.parseCache.get(docId);
    if (cached && cached.content_hash === contentHash) {
      return cached;
    }
    return undefined;
  }

  getTitleAlias(relPath: string): string | null {
    return this.titleAliasesByRelPath.get(normalizeLinkRelPathKey(relPath)) ?? null;
  }

  publish(
    nextCache: Map<string, ParsedDocCacheEntry>,
    outgoingBySourceId: Map<string, IndexedDocumentLink[]>,
    incomingByTargetId: Map<string, IndexedDocumentLink[]>,
    titleAliasesByRelPath: ReadonlyMap<string, string | null>,
  ): DocumentLinkSnapshot {
    this.parseCache.clear();
    for (const [k, v] of nextCache) {
      this.parseCache.set(k, v);
    }
    this.titleAliasesByRelPath.clear();
    for (const [relPath, alias] of titleAliasesByRelPath) {
      if (alias) this.titleAliasesByRelPath.set(normalizeLinkRelPathKey(relPath), alias);
    }
    this.snapshot = {
      batchVersion: this.snapshot.batchVersion + 1,
      outgoingBySourceId,
      incomingByTargetId,
    };
    return this.snapshot;
  }

  clear(): void {
    this.parseCache.clear();
    this.titleAliasesByRelPath.clear();
    this.snapshot = EMPTY_SNAPSHOT;
  }
}
