import type { PendingConcept, WikilinkOccurrence } from "@cheeses/shared";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type {
  DiscoverInput,
  DiscoverOutput,
  DiscoveredDocumentResult,
  DiscovererPort,
} from "./types.js";
import { extractWikilinksFromMarkdown } from "./wikilink-ast-extract.js";
import { type PendingBucket, scanDocumentWikilinks } from "./wikilink-doc-scanner.js";
import { buildWikilinkLookupIndex } from "./wikilink-lookup-index.js";

/**
 * 0.1 read-only AST wikilink discoverer built on `unified` + `remark-parse`.
 * 入口仅保留 parser 实例、按 `(document_id, content_hash)` 复用的纯 AST 提取缓存与编排；
 * 查找表与逐篇扫描分别在 `wikilink-lookup-index.ts` 与 `wikilink-doc-scanner.ts`。
 */
export class RemarkWikilinkDiscoverer implements DiscovererPort {
  private readonly parser = unified().use(remarkParse);
  /** 按 (document_id, content_hash) 缓存纯 AST 双链提取结果，超 5000 条清缓存防泄漏（F8）。 */
  private wikilinkCache = new Map<
    string,
    { readonly content_hash: string; readonly wikilinks: WikilinkOccurrence[] }
  >();

  extractWikilinks(markdown: string): WikilinkOccurrence[] {
    return extractWikilinksFromMarkdown(this.parser, markdown);
  }

  discover(input: DiscoverInput): DiscoverOutput {
    const lookupIndex = buildWikilinkLookupIndex(input.certifiedConcepts);
    const documentsResult = new Map<string, DiscoveredDocumentResult>();
    const pendingByKey = new Map<string, PendingBucket>();

    for (const docInput of input.documents) {
      const { document: doc, content_markdown: markdown } = docInput;
      const cached = this.wikilinkCache.get(doc.id);
      const wikilinks =
        cached && cached.content_hash === doc.content_hash && doc.content_hash.length > 0
          ? cached.wikilinks
          : this.extractWikilinks(markdown);
      if (doc.content_hash.length > 0) {
        if (this.wikilinkCache.size >= 5000 && !this.wikilinkCache.has(doc.id)) {
          this.wikilinkCache.clear();
        }
        this.wikilinkCache.set(doc.id, { content_hash: doc.content_hash, wikilinks });
      }
      documentsResult.set(
        doc.id,
        scanDocumentWikilinks({
          doc,
          wikilinks,
          lookupIndex,
          decisions: input.decisions,
          pendingByKey,
          isDocumentLinkTarget: input.isDocumentLinkTarget,
        }),
      );
    }

    const pendingConcepts: PendingConcept[] = [...pendingByKey.values()]
      .filter((bucket) => bucket.evidence.length > 0)
      .map((bucket) => ({
        pending_key: bucket.pending_key,
        name: bucket.name,
        certification: "pending" as const,
        evidence: bucket.evidence,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    return {
      documents: documentsResult,
      pendingConcepts,
    };
  }
}
