import type { IgnorePathEntry } from "@cheeses/shared";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import type { ReadModelStore } from "../../core/read-model.js";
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
 * 基于 `ReadModelStore` 当前全库活跃文档与已排除路径集合，构造文档互链目标消歧谓词：
 * - 命中库内唯一 `.md` 目标（`status === "resolved"`）时返回 `true`，供发现层跳过进待确认桶；
 * - 重名歧义、未解析或仅命中排除路径时返回 `false`，不误吞也不泄漏排除目录信息。
 */
export function createDocumentLinkTargetPredicate(
  store: Pick<ReadModelStore, "documentsById" | "getOntology">,
): (sourceRelativePath: string, rawTarget: string) => boolean {
  const ignorePaths: readonly IgnorePathEntry[] = store.getOntology().ignore_paths ?? [];
  const entries: LinkTargetCatalogEntry[] = [];
  const excludedRelPaths = new Set<string>();

  for (const runtimeDoc of store.documentsById.values()) {
    const doc = runtimeDoc.document;
    if (doc.mount_status !== "mounted") continue;
    if (doc.excluded_by_blacklist || isBlacklistedRelPath(doc.relative_path, ignorePaths)) {
      excludedRelPaths.add(doc.relative_path);
      continue;
    }
    entries.push({
      document_id: doc.id,
      relative_path: doc.relative_path,
      title: doc.title,
      subpaths: EMPTY_SUBPATHS,
    });
  }

  const catalog = buildLinkTargetCatalog(entries, excludedRelPaths, true);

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
