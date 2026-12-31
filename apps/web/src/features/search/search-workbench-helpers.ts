import type { ConceptDetailResponse, PassageKind, SearchConceptHit } from "@cheeses/shared";

export type SearchScopeTab = "all" | "documents" | "passages" | "concepts";

export const PASSAGE_KIND_LABELS: Record<PassageKind, string> = {
  prose: "正文",
  list: "列表",
  code: "代码",
  blockquote: "引语",
  callout: "提示块",
};

export const PASSAGE_COLLAPSE_MAX_LINES = 8;
const PASSAGE_COLLAPSE_MAX_CHARS = 360;

export function isPassageContentCollapsible(content: string): boolean {
  if (content.length > PASSAGE_COLLAPSE_MAX_CHARS) return true;
  let lineCount = 1;
  for (let i = 0; i < content.length; i += 1) {
    if (content.charCodeAt(i) === 10) {
      lineCount += 1;
      if (lineCount > PASSAGE_COLLAPSE_MAX_LINES) return true;
    }
  }
  return false;
}

interface SearchConceptChild {
  id: string;
  name: string;
  relationLabel: string;
  summary: string;
}

export interface SearchConceptDisplayNode {
  id: string;
  pendingKey?: string;
  name: string;
  domainName: string;
  summary: string;
  aliases: string[];
  hasPii: boolean;
  children: SearchConceptChild[];
}

export function hitToConceptDisplayNode(
  hit: SearchConceptHit,
  detail?: ConceptDetailResponse | null,
  domainNameById?: ReadonlyMap<string, string>,
): SearchConceptDisplayNode {
  const children: SearchConceptChild[] = detail
    ? detail.relations.slice(0, 5).map((rel) => ({
        id: rel.peer_id,
        name: rel.peer_name,
        relationLabel: rel.relation_display_name,
        summary: rel.direction === "outgoing" ? "出向关联" : "入向关联",
      }))
    : [];
  const primaryDomainId = detail?.concept.domain_ids[0];
  const resolvedDomainName = primaryDomainId ? domainNameById?.get(primaryDomainId) : undefined;
  return {
    id: hit.pending_key ?? hit.id,
    pendingKey: hit.pending_key,
    name: hit.name,
    domainName: resolvedDomainName ?? (hit.certification === "pending" ? "待确认候选" : "概念库"),
    summary: detail?.concept.summary || hit.summary || hit.snippet,
    aliases: detail?.concept.aliases ?? hit.aliases,
    hasPii: detail?.pii_tagged ?? false,
    children,
  };
}
