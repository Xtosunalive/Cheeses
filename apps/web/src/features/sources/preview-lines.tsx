import {
  type DocumentAmbiguousWikilink,
  type DocumentResolvedLink,
  normalizeTerm,
} from "@cheeses/shared";
import { buildDocumentLinksByLine, openResolvedDocumentLink } from "./document-link-pill";
import type { RenderConceptPillDeps } from "./wikilink-pill-primitives";
import type { DocumentConceptTokenInfo } from "./wikilink-utils";

/**
 * 行内药丸依赖装配（v3.6.2 / M41 验收修订纯拆自组件体，仅搬不改行为）：
 * 按行归并歧义双链与文档链接列号索引，并挂接打开文档动作。
 */
export function buildPreviewPillDeps({
  ambiguousWikilinks,
  documentLinks,
  onOpenDocument,
  activeEntityKey,
  onSelectConcept,
  lineBindingByLine,
  onSelectAmbiguousWikilink,
}: {
  ambiguousWikilinks: readonly DocumentAmbiguousWikilink[];
  documentLinks?: DocumentResolvedLink[];
  onOpenDocument?: (documentId: string, lineNo?: number) => void;
  activeEntityKey?: string | null;
  onSelectConcept?: (entityKey: string, lineNo: number) => void;
  lineBindingByLine?: Map<number, Map<string, DocumentConceptTokenInfo>>;
  onSelectAmbiguousWikilink?: (item: DocumentAmbiguousWikilink, element: HTMLElement) => void;
}): RenderConceptPillDeps {
  const ambiguousByLineTarget = new Map<string, DocumentAmbiguousWikilink>();
  for (const item of ambiguousWikilinks) {
    const norm = normalizeTerm(item.target);
    if (norm) {
      ambiguousByLineTarget.set(`${item.line}::${norm}`, item);
    }
  }

  return {
    activeEntityKey,
    onSelectConcept,
    lineBindingByLine,
    ambiguousByLineTarget,
    onSelectAmbiguousWikilink,
    documentLinksByLine: buildDocumentLinksByLine(documentLinks ?? []),
    onOpenDocumentLink: onOpenDocument
      ? (link: DocumentResolvedLink) => openResolvedDocumentLink(link, onOpenDocument)
      : undefined,
  };
}
