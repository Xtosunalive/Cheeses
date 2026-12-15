import type {
  ConceptDetailResponse,
  PassageAnchor,
  PassageKind,
  PassageLinkRelationType,
  PassageRecord,
  SearchConceptHit,
} from "@cheeses/shared";

export type SearchScopeTab = "all" | "passages" | "concepts";

export const PASSAGE_KIND_LABELS: Record<PassageKind, string> = {
  prose: "正文",
  list: "列表",
  code: "代码",
  blockquote: "引语",
  callout: "提示块",
};

export const PASSAGE_LINK_RELATION_LABELS: Record<PassageLinkRelationType, string> = {
  corrects: "更正",
  followup: "后续",
  same_event: "同事件",
};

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

export function buildPassageAnchor(passage: PassageRecord): PassageAnchor {
  return {
    document_id: passage.document_id,
    relative_path: passage.relative_path,
    block_id: passage.block_id,
    selector: {
      exact: (passage.content.trim() || " ").slice(0, 200),
      prefix: "",
      suffix: "",
    },
    last_start_line: passage.start_line,
    last_end_line: passage.end_line,
  };
}
