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
 * 入口仅保留 parser 实例与编排；查找表与逐篇扫描分别在 `wikilink-lookup-index.ts` 与 `wikilink-doc-scanner.ts`。
 */
export class RemarkWikilinkDiscoverer implements DiscovererPort {
  private readonly parser = unified().use(remarkParse);

  extractWikilinks(markdown: string): WikilinkOccurrence[] {
    return extractWikilinksFromMarkdown(this.parser, markdown);
  }

  discover(input: DiscoverInput): DiscoverOutput {
    const lookupIndex = buildWikilinkLookupIndex(input.certifiedConcepts);
    const documentsResult = new Map<string, DiscoveredDocumentResult>();
    const pendingByKey = new Map<string, PendingBucket>();

    for (const docInput of input.documents) {
      const wikilinks = this.extractWikilinks(docInput.content_markdown);
      documentsResult.set(
        docInput.document.id,
        scanDocumentWikilinks({
          doc: docInput.document,
          wikilinks,
          lookupIndex,
          decisions: input.decisions,
          pendingByKey,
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
