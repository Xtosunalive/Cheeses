import type { IgnorePathEntry } from "@cheeses/shared";
import { isDocumentVisibleToActor } from "../../core/document-visibility.js";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { getRuntimeTitleAlias } from "../../core/visible-doc-link-filter.js";
import type { DocumentSubpathIndex, ExtractedDocumentLink } from "./document-link-extract.js";
import {
  type LinkTargetCatalogEntry,
  buildLinkTargetCatalog,
  resolveDocumentLinkTarget,
} from "./document-link-target.js";

const EMPTY_SUBPATHS: DocumentSubpathIndex = {
  headings: new Map(),
  blocks: new Map(),
};

/**
 * 基于 `ReadModelStore` 当前对读者可见的活跃文档集合，构造文档互链目标消歧谓词：
 * - 仅纳入 `isDocumentVisibleToActor` 为 `true` 的文档，不混入不可见或排除路径，彻底消除存在性侧信道；
 * - 命中可见唯一 `.md` 目标（`status === "resolved"`）时返回 `true`，重名歧义或未解析时返回 `false`。
 */
export function createDocumentLinkTargetPredicate(
  store: Pick<ReadModelStore, "documentsById" | "getOntology">,
  actor?: ActorFilter,
): (sourceRelativePath: string, rawTarget: string) => boolean {
  const ignorePaths: readonly IgnorePathEntry[] = store.getOntology().ignore_paths ?? [];
  const entries: LinkTargetCatalogEntry[] = [];

  for (const runtimeDoc of store.documentsById.values()) {
    if (!isDocumentVisibleToActor(runtimeDoc, actor, ignorePaths)) {
      continue;
    }
    const doc = runtimeDoc.document;
    entries.push({
      document_id: doc.id,
      relative_path: doc.relative_path,
      title: doc.title,
      title_alias: getRuntimeTitleAlias(runtimeDoc),
      subpaths: EMPTY_SUBPATHS,
    });
  }

  const catalog = buildLinkTargetCatalog(entries, new Set<string>(), true);

  return (sourceRelativePath: string, rawTarget: string): boolean => {
    const targetPath = rawTarget.trim();
    if (!targetPath) return false;
    const link: ExtractedDocumentLink = {
      link_kind: "wikilink",
      line: 1,
      column: 1,
      offset: 0,
      raw_target: rawTarget,
      target_path: targetPath,
      subpath_kind: null,
      subpath: null,
      display_text: null,
      excerpt: "",
    };
    return resolveDocumentLinkTarget(sourceRelativePath, link, catalog).status === "resolved";
  };
}
