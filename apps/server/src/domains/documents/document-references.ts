import {
  CheesesError,
  type DocumentReferencesQuery,
  type DocumentReferencesResponse,
  type DocumentResolvedLink,
} from "@cheeses/shared";
import { isDocumentVisibleToActor } from "../../core/document-visibility.js";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import type { DocumentLinkIndex, IndexedDocumentLink } from "./document-link-index.js";
import { refreshDocumentLinkIndex } from "./document-link-refresh.js";
import {
  buildReferencesIndexEpoch,
  paginateVisibleReferenceGroups,
  resolveReferencesCursorOffset,
} from "./reference-page.js";

/**
 * 文档自然引用双端校验读服务（M36 / VAL-18 / VAL-20）：
 * - 每次读取均按当前读者与当前 `ignore_paths` 实时复核来源与目标双端可见性；
 * - 不可读或已排除的目标不泄露路径、标题、摘要或隐藏数量。
 */
export class DocumentReferencesService {
  constructor(
    private readonly store: ReadModelStore,
    private readonly linkIndex: DocumentLinkIndex,
    private readonly getLibraryId: () => string = () => "default",
    private readonly libraryRealDir?: string,
  ) {}

  private ensureSnapshot() {
    const snap = this.linkIndex.getSnapshot();
    if (snap.batchVersion === 0 && this.store.documentsById.size > 0) {
      return refreshDocumentLinkIndex(this.linkIndex, this.store, {
        libraryRealDir: this.libraryRealDir,
      });
    }
    return snap;
  }

  getResolvedLinksForDocument(docId: string, actor?: ActorFilter): DocumentResolvedLink[] {
    const ignorePaths = this.store.getOntology().ignore_paths;
    const sourceDoc = this.store.documentsById.get(docId);
    if (!isDocumentVisibleToActor(sourceDoc, actor, ignorePaths)) {
      return [];
    }
    const snapshot = this.ensureSnapshot();
    const rawLinks = snapshot.outgoingBySourceId.get(docId) ?? [];
    const out: DocumentResolvedLink[] = [];

    for (const link of rawLinks) {
      if (link.target_document_id === docId) continue;
      if (link.status === "resolved" && link.target_document_id) {
        const targetDoc = this.store.documentsById.get(link.target_document_id);
        if (isDocumentVisibleToActor(targetDoc, actor, ignorePaths)) {
          out.push({
            link_kind: link.link_kind,
            line: link.source_line,
            column: link.source_column,
            offset: link.source_offset,
            raw_target: link.raw_target,
            display_text: link.display_text,
            status: "resolved",
            target_document_id: targetDoc.document.id,
            target_relative_path: targetDoc.document.relative_path,
            target_title: targetDoc.document.title,
            target_line: link.target_line,
            subpath_kind: link.subpath_kind,
            subpath: link.subpath,
            target_subpath_missing: link.target_subpath_missing,
          });
          continue;
        }
      }

      // 不可读目标统一降为 unresolved，绝不透出隐藏目标的路径、标题或存在性
      out.push({
        link_kind: link.link_kind,
        line: link.source_line,
        column: link.source_column,
        offset: link.source_offset,
        raw_target: link.raw_target,
        display_text: link.display_text,
        status: link.status === "ambiguous" ? "ambiguous" : "unresolved",
        target_document_id: null,
        target_relative_path: null,
        target_title: null,
        target_line: null,
        subpath_kind: link.subpath_kind,
        subpath: link.subpath,
        target_subpath_missing: false,
      });
    }

    return out;
  }

  queryReferences(
    docId: string,
    query: DocumentReferencesQuery,
    actor?: ActorFilter,
  ): DocumentReferencesResponse {
    const ignorePaths = this.store.getOntology().ignore_paths;
    const focusDoc = this.store.documentsById.get(docId);
    if (!isDocumentVisibleToActor(focusDoc, actor, ignorePaths)) {
      throw new CheesesError(404, "NOT_FOUND", "未找到对应的原始文档。");
    }

    const snapshot = this.ensureSnapshot();
    const meta = this.store.getMeta();
    const libraryId = this.getLibraryId();
    const indexEpoch = buildReferencesIndexEpoch({
      batchVersion: snapshot.batchVersion,
      ontologyVersion: meta.currentOntologyVersion,
      lastSyncedAt: meta.lastSyncedAt,
      docContentHash: focusDoc.document.content_hash ?? focusDoc.document.acknowledged_hash,
      actor,
      direction: query.direction,
    });
    const cursorState = resolveReferencesCursorOffset(query.cursor, libraryId, indexEpoch);
    if (!cursorState.ok) {
      return {
        document_id: docId,
        direction: query.direction,
        document_count: 0,
        occurrence_count: 0,
        items: [],
        next_cursor: null,
        cursor_invalidated: true,
      };
    }

    const rawRecords =
      query.direction === "incoming"
        ? (snapshot.incomingByTargetId.get(docId) ?? [])
        : (snapshot.outgoingBySourceId.get(docId) ?? []);

    const visiblePairs: Array<{
      readonly link: IndexedDocumentLink;
      readonly peerDoc: RuntimeDocument;
    }> = [];
    for (const link of rawRecords) {
      if (link.status !== "resolved" || !link.target_document_id) continue;
      if (link.source_document_id === link.target_document_id) continue;
      const peerId =
        query.direction === "incoming" ? link.source_document_id : link.target_document_id;
      const peerDoc = this.store.documentsById.get(peerId);
      if (!isDocumentVisibleToActor(peerDoc, actor, ignorePaths)) continue;
      visiblePairs.push({ link, peerDoc });
    }

    return paginateVisibleReferenceGroups({
      documentId: docId,
      direction: query.direction,
      visiblePairs,
      limit: query.limit,
      offset: cursorState.offset,
      libraryId,
      indexEpoch,
    });
  }
}
