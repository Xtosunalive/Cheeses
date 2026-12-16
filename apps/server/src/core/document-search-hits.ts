import type { SearchDocumentHit } from "@cheeses/shared";
import type { RuntimeDocument } from "./read-model.js";
import { locateInOriginalText } from "./sqlite-fts.js";

/**
 * 文档检索命中回源与去重纯逻辑（M35）：
 * - 展示路径、标题与来源根一律回源 `RuntimeDocument.document` 真身，绝不使用 FTS5 分词串；
 * - 仅文件名或路径命中、正文未匹配时省略 `locator`，绝不伪造命中行号。
 */
export function buildDocumentSearchHit(
  runtimeDoc: RuntimeDocument,
  variantQ: string,
  variantTokens: readonly string[],
  snippetSanitizer?: (text: string) => string,
): SearchDocumentHit {
  const doc = runtimeDoc.document;
  const originalText = runtimeDoc.content_markdown ?? "";
  const hit = originalText
    ? locateInOriginalText(originalText, variantQ, variantTokens)
    : undefined;
  const rawSnippet = hit?.snippet ?? doc.title;
  const snippet =
    runtimeDoc.pii_tagged && snippetSanitizer ? snippetSanitizer(rawSnippet) : rawSnippet;

  return {
    id: doc.id,
    source_root: doc.source_root,
    relative_path: doc.relative_path,
    title: doc.title,
    snippet,
    ...(hit ? { locator: `L${hit.line}` } : {}),
    author_user_id: doc.author_user_id ?? null,
  };
}

export function dedupeDocumentHits(hits: readonly SearchDocumentHit[]): SearchDocumentHit[] {
  const seen = new Set<string>();
  const out: SearchDocumentHit[] = [];
  for (const hit of hits) {
    if (seen.has(hit.id)) continue;
    seen.add(hit.id);
    out.push(hit);
  }
  return out;
}
